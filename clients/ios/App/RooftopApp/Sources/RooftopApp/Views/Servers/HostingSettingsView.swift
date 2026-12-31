import SwiftUI
import UIKit

/// Owner-only self-hosted VPS settings store & views pushed from `ServerSettingsView`.
@MainActor
final class HostingSettingsStore: ObservableObject {
    @Published var snapshot: HostingSnapshot?
    @Published var loading = false
    @Published var busy = false
    @Published var error: String?
    @Published var notice: (isError: Bool, text: String)?

    @Published var smtpHost = ""
    @Published var smtpPort = "587"
    @Published var smtpSecurity = "starttls"
    @Published var smtpFrom = ""
    @Published var smtpUser = ""
    @Published var smtpPass = ""
    @Published var smtpTestTo = ""
    @Published var uploadLimitMb = "500"

    private var loadedBase = ""

    func load(app: AppModel, force: Bool = false) async {
        let base = app.activeServerURL.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard !base.isEmpty else { return }
        if !force, loadedBase == base, (loading || snapshot != nil) { return }
        guard let token = app.serverUploadToken, !token.isEmpty else {
            error = app.l10n.t(
                "Session serveur non prête : attends une seconde et réessaie.",
                "Server session not ready yet: wait a second and try again."
            )
            return
        }
        loadedBase = base
        loading = true
        error = nil
        do {
            let snap = try await app.api.fetchHosting(baseURL: base, uploadToken: token)
            guard app.activeServerURL.trimmingCharacters(in: CharacterSet(charactersIn: "/")) == base else { return }
            snapshot = snap
            smtpHost = snap.smtp.host
            smtpPort = snap.smtp.port > 0 ? "\(snap.smtp.port)" : "587"
            if snap.smtp.secure {
                smtpSecurity = "tls"
            } else if snap.smtp.requireTLS == true {
                smtpSecurity = "starttls"
            } else if snap.smtp.requireTLS == false || snap.smtp.port == 25 {
                smtpSecurity = "plain"
            } else {
                smtpSecurity = "starttls"
            }
            smtpFrom = snap.smtp.from
            smtpUser = snap.smtp.user
            smtpPass = ""
            uploadLimitMb = "\(snap.uploadLimit?.maxMb ?? 500)"
        } catch let err {
            error = friendlyError(err, l10n: app.l10n)
        }
        loading = false
    }

    func toggleAuth(app: AppModel, next: HostingAuthMethods) async {
        guard !busy, let token = app.serverUploadToken, !token.isEmpty else { return }
        if !next.emailPassword && !next.emailCode {
            notice = (true, app.l10n.t("Garde au moins une méthode de connexion active.", "Keep at least one sign-in method enabled."))
            return
        }
        busy = true
        notice = nil
        do {
            try await app.api.saveHostingAuth(baseURL: app.activeServerURL, uploadToken: token, auth: next)
            notice = (false, app.l10n.t("Méthodes de connexion enregistrées.", "Sign-in methods saved."))
            await load(app: app, force: true)
        } catch let err {
            notice = (true, friendlyError(err, l10n: app.l10n))
        }
        busy = false
    }

    func saveUploadLimit(app: AppModel) async {
        guard !busy, let token = app.serverUploadToken, !token.isEmpty else { return }
        guard let maxMb = Int(uploadLimitMb.trimmingCharacters(in: .whitespacesAndNewlines)),
              (1...10_240).contains(maxMb) else {
            notice = (true, app.l10n.t("Limite invalide (1 à 10 240 Mo).", "Invalid limit (1 to 10,240 MB)."))
            return
        }
        busy = true
        notice = nil
        do {
            try await app.api.saveHostingUploadLimit(baseURL: app.activeServerURL, uploadToken: token, maxMb: maxMb)
            app.serverInfo.uploadMaxBytes = Int64(maxMb) * 1024 * 1024
            notice = (false, app.l10n.t("Limite de fichier mise à jour.", "Upload limit updated."))
            await load(app: app, force: true)
        } catch let err {
            notice = (true, friendlyError(err, l10n: app.l10n))
        }
        busy = false
    }

    func saveSmtp(app: AppModel) async {
        guard !busy, let token = app.serverUploadToken, !token.isEmpty else { return }
        let host = smtpHost.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !host.isEmpty else {
            notice = (true, app.l10n.t("Indique un serveur SMTP valide.", "Enter a valid SMTP host."))
            return
        }
        busy = true
        notice = nil
        let req = HostingSmtpSaveRequest(
            host: host,
            port: Int(smtpPort.trimmingCharacters(in: .whitespacesAndNewlines)) ?? 587,
            secure: smtpSecurity == "tls",
            requireTLS: smtpSecurity == "starttls",
            user: smtpUser.trimmingCharacters(in: .whitespacesAndNewlines),
            pass: smtpPass,
            clearPass: false,
            from: smtpFrom.trimmingCharacters(in: .whitespacesAndNewlines)
        )
        do {
            try await app.api.saveHostingSmtp(baseURL: app.activeServerURL, uploadToken: token, req: req)
            notice = (false, app.l10n.t("Configuration SMTP enregistrée.", "SMTP settings saved."))
            await load(app: app, force: true)
        } catch let err {
            notice = (true, friendlyError(err, l10n: app.l10n))
        }
        busy = false
    }

    func clearSmtp(app: AppModel) async {
        guard !busy, let token = app.serverUploadToken, !token.isEmpty else { return }
        busy = true
        notice = nil
        do {
            try await app.api.clearHostingSmtp(baseURL: app.activeServerURL, uploadToken: token)
            notice = (false, app.l10n.t("Configuration SMTP effacée.", "SMTP settings cleared."))
            await load(app: app, force: true)
        } catch let err {
            notice = (true, friendlyError(err, l10n: app.l10n))
        }
        busy = false
    }

    func testSmtp(app: AppModel) async {
        guard !busy, let token = app.serverUploadToken, !token.isEmpty else { return }
        let to = smtpTestTo.trimmingCharacters(in: .whitespacesAndNewlines)
        guard to.contains("@") else {
            notice = (true, app.l10n.t("Indique une adresse destinataire valide.", "Enter a valid recipient email."))
            return
        }
        busy = true
        notice = nil
        do {
            try await app.api.testHostingSmtp(baseURL: app.activeServerURL, uploadToken: token, to: to)
            notice = (false, "\(app.l10n.t("E-mail de test envoyé à", "Test email sent to")) \(to)")
        } catch let err {
            notice = (true, friendlyError(err, l10n: app.l10n))
        }
        busy = false
    }

    func toggleBan(app: AppModel, account: HostingAccount) async {
        guard !busy, let token = app.serverUploadToken, !token.isEmpty else { return }
        busy = true
        notice = nil
        let nextBan = !account.banned
        do {
            try await app.api.setHostingAccountBan(baseURL: app.activeServerURL, uploadToken: token, accountID: account.id, banned: nextBan)
            notice = (false, nextBan
                ? app.l10n.t("Compte banni de ce serveur.", "Account banned from this server.")
                : app.l10n.t("Bannissement levé.", "Ban lifted."))
            await load(app: app, force: true)
        } catch let err {
            notice = (true, friendlyError(err, l10n: app.l10n))
        }
        busy = false
    }

    func deleteAccount(app: AppModel, account: HostingAccount) async {
        guard !busy, let token = app.serverUploadToken, !token.isEmpty else { return }
        busy = true
        notice = nil
        do {
            try await app.api.deleteHostingAccount(baseURL: app.activeServerURL, uploadToken: token, accountID: account.id)
            notice = (false, app.l10n.t("Compte supprimé de ce VPS.", "Account deleted from this VPS."))
            await load(app: app, force: true)
        } catch let err {
            notice = (true, friendlyError(err, l10n: app.l10n))
        }
        busy = false
    }

    private func friendlyError(_ err: Error, l10n: L10n) -> String {
        let raw: String
        if case RooftopAPIError.http(_, let msg) = err {
            raw = msg
        } else {
            raw = err.localizedDescription
        }
        switch raw.trimmingCharacters(in: .whitespacesAndNewlines) {
        case "no_account_method":
            return l10n.t("Garde au moins une méthode de connexion active.", "Keep at least one sign-in method enabled.")
        case "not_configured":
            return l10n.t("Enregistre le SMTP avant d'envoyer un test.", "Save SMTP before sending a test email.")
        case "smtp_test_failed":
            return l10n.t("L’envoi de l’e-mail test a échoué. Vérifie tes identifiants SMTP.", "Test email delivery failed. Check your SMTP credentials.")
        case "invalid_host":
            return l10n.t("Indique un serveur SMTP valide.", "Enter a valid SMTP host.")
        case "invalid_port":
            return l10n.t("Port SMTP invalide (1 à 65535).", "Invalid SMTP port (1 to 65535).")
        case "invalid_from":
            return l10n.t("Indique une adresse expéditrice valide.", "Enter a valid sender email address.")
        case "invalid_to":
            return l10n.t("Indique une adresse destinataire valide.", "Enter a valid recipient email.")
        case "self_action":
            return l10n.t("Impossible sur ton propre compte.", "Cannot perform this action on your own account.")
        case "protected_owner":
            return l10n.t("Le compte propriétaire est protégé.", "The owner account is protected.")
        case "invalid_upload_limit":
            return l10n.t("Limite invalide (1 à 10 240 Mo).", "Invalid limit (1 to 10,240 MB).")
        case "owner_required", "forbidden":
            return l10n.t("Réservé au propriétaire de ce VPS.", "Owner access required on this VPS.")
        case "unauthorized":
            return l10n.t("Session expirée : reconnecte-toi au serveur.", "Session expired: reconnect to this server.")
        default:
            return raw
        }
    }
}

struct HostingAuthSettingsView: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette
    @ObservedObject var store: HostingSettingsStore
    @State private var showPass = false
    @State private var smtpExpanded = false

    var body: some View {
        List {
            if let notice = store.notice {
                Section {
                    Text(notice.text)
                        .font(.ui(.footnote, .medium))
                        .foregroundColor(notice.isError ? palette.dangerText : palette.success)
                }
                .listRowBackground(palette.surface)
            }
            if let snap = store.snapshot {
                Section(app.l10n.t("Méthodes de connexion", "Sign-in methods")) {
                    Toggle(isOn: Binding(
                        get: { snap.authMethods.emailPassword },
                        set: { val in Task { await store.toggleAuth(app: app, next: HostingAuthMethods(emailCode: snap.authMethods.emailCode, emailPassword: val, passkey: snap.authMethods.passkey)) } }
                    )) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(app.l10n.t("E-mail + mot de passe", "Email + password")).foregroundColor(palette.textPrimary)
                            Text(app.l10n.t("Fonctionne sans serveur SMTP.", "Works with zero SMTP configuration.")).font(.ui(.caption)).foregroundColor(palette.textMuted)
                        }
                    }
                    .tint(palette.accent)
                    .disabled(store.busy)

                    Toggle(isOn: Binding(
                        get: { snap.authMethods.emailCode },
                        set: { val in Task { await store.toggleAuth(app: app, next: HostingAuthMethods(emailCode: val, emailPassword: snap.authMethods.emailPassword, passkey: snap.authMethods.passkey)) } }
                    )) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(app.l10n.t("Code par e-mail (6 chiffres)", "Email + 6-digit code")).foregroundColor(palette.textPrimary)
                            Text(snap.smtp.configured
                                 ? app.l10n.t("Envoie un code unique via ton SMTP.", "Sends a one-time code via your SMTP.")
                                 : app.l10n.t("Optionnel. Configure un SMTP ci-dessous.", "Optional. Configure SMTP below."))
                                .font(.ui(.caption)).foregroundColor(palette.textMuted)
                        }
                    }
                    .tint(palette.accent)
                    .disabled(store.busy)

                    Toggle(isOn: Binding(
                        get: { snap.authMethods.passkey },
                        set: { val in Task { await store.toggleAuth(app: app, next: HostingAuthMethods(emailCode: snap.authMethods.emailCode, emailPassword: snap.authMethods.emailPassword, passkey: val)) } }
                    )) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(app.l10n.t("Clé d'accès (Passkey)", "Passkey")).foregroundColor(palette.textPrimary)
                            Text(app.l10n.t("Connexion sans mot de passe.", "Passwordless sign-in.")).font(.ui(.caption)).foregroundColor(palette.textMuted)
                        }
                    }
                    .tint(palette.accent)
                    .disabled(store.busy)
                }
                .listRowBackground(palette.surface)

                Section {
                    if !snap.smtp.configured && !smtpExpanded {
                        Text(app.l10n.t(
                            "Facultatif. Utile uniquement pour la connexion par code à 6 chiffres. Les mots de passe fonctionnent sans SMTP.",
                            "Optional. Only needed for 6-digit email sign-in codes. Password sign-in works with zero SMTP."
                        ))
                        .font(.ui(.caption))
                        .foregroundColor(palette.textMuted)
                        Button {
                            smtpExpanded = true
                        } label: {
                            Text(app.l10n.t("Configurer un SMTP", "Configure SMTP"))
                                .font(.ui(.subheadline, .semibold))
                                .foregroundColor(palette.accent)
                        }
                    } else {
                        TextField("smtp.resend.com", text: $store.smtpHost)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                        TextField("587", text: $store.smtpPort)
                            .keyboardType(.numberPad)
                        Picker(app.l10n.t("Sécurité", "Security"), selection: $store.smtpSecurity) {
                            Text("STARTTLS").tag("starttls")
                            Text("TLS").tag("tls")
                            Text(app.l10n.t("Aucun", "Plain")).tag("plain")
                        }
                        TextField("Rooftop <noreply@example.com>", text: $store.smtpFrom)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .keyboardType(.emailAddress)
                        TextField(app.l10n.t("Utilisateur SMTP", "SMTP username"), text: $store.smtpUser)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                        HStack {
                            Group {
                                if showPass {
                                    TextField(snap.smtp.hasPass ? app.l10n.t("Enregistré (laisser vide)", "Saved (leave blank)") : app.l10n.t("Mot de passe SMTP", "SMTP password"), text: $store.smtpPass)
                                } else {
                                    SecureField(snap.smtp.hasPass ? app.l10n.t("Enregistré (laisser vide)", "Saved (leave blank)") : app.l10n.t("Mot de passe SMTP", "SMTP password"), text: $store.smtpPass)
                                }
                            }
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            Button { showPass.toggle() } label: {
                                Image(systemName: showPass ? "eye.slash" : "eye").foregroundColor(palette.textMuted)
                            }
                            .buttonStyle(.borderless)
                        }
                        Button {
                            Task { await store.saveSmtp(app: app) }
                        } label: {
                            Text(app.l10n.t("Enregistrer le SMTP", "Save SMTP")).font(.ui(.subheadline, .semibold)).foregroundColor(palette.accent)
                        }
                        .disabled(store.busy)
                        if snap.smtp.configured {
                            Button(role: .destructive) {
                                smtpExpanded = false
                                Task { await store.clearSmtp(app: app) }
                            } label: {
                                Text(app.l10n.t("Effacer le SMTP", "Clear SMTP"))
                            }
                            .disabled(store.busy)
                        } else {
                            Button {
                                smtpExpanded = false
                            } label: {
                                Text(app.l10n.t("Masquer", "Hide")).foregroundColor(palette.textMuted)
                            }
                        }
                    }
                } header: {
                    Text(snap.smtp.configured
                         ? app.l10n.t("Serveur SMTP sortant", "Outgoing SMTP")
                         : app.l10n.t("Serveur SMTP (optionnel)", "Outgoing SMTP (optional)"))
                }
                .listRowBackground(palette.surface)

                if snap.smtp.configured {
                    Section(app.l10n.t("Envoyer un e-mail de test", "Send a test email")) {
                        TextField("you@example.com", text: $store.smtpTestTo)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .keyboardType(.emailAddress)
                        Button {
                            Task { await store.testSmtp(app: app) }
                        } label: {
                            Text(app.l10n.t("Envoyer le test", "Send test")).foregroundColor(palette.accent)
                        }
                        .disabled(store.busy)
                    }
                    .listRowBackground(palette.surface)
                }
            } else if let err = store.error {
                Section {
                    Text(err).foregroundColor(palette.dangerText)
                    Button(app.l10n.t("Réessayer", "Retry")) { Task { await store.load(app: app, force: true) } }
                }
                .listRowBackground(palette.surface)
            } else {
                Section {
                    HStack { Spacer(); ProgressView().tint(palette.accent); Spacer() }
                }
                .listRowBackground(palette.surface)
            }
        }
        .listStyle(.insetGrouped)
        .scrollContentBackground(.hidden)
        .background(palette.bg)
        .navigationTitle(app.l10n.t("Connexion & SMTP", "Login & SMTP"))
        .navigationBarTitleDisplayMode(.inline)
        .task { await store.load(app: app) }
    }
}

struct HostingAccountsSettingsView: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette
    @ObservedObject var store: HostingSettingsStore
    @State private var query = ""
    @State private var pendingDelete: HostingAccount?

    private var filtered: [HostingAccount] {
        let all = store.snapshot?.accounts ?? []
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !q.isEmpty else { return all }
        return all.filter { $0.name.lowercased().contains(q) || $0.email.lowercased().contains(q) }
    }

    var body: some View {
        List {
            if let notice = store.notice {
                Section {
                    Text(notice.text)
                        .font(.ui(.footnote, .medium))
                        .foregroundColor(notice.isError ? palette.dangerText : palette.success)
                }
                .listRowBackground(palette.surface)
            }
            if store.snapshot != nil {
                Section {
                    if filtered.isEmpty {
                        Text(app.l10n.t("Aucun compte trouvé.", "No accounts found.")).foregroundColor(palette.textMuted)
                    }
                    ForEach(filtered) { acct in
                        VStack(alignment: .leading, spacing: 6) {
                            HStack(spacing: 6) {
                                Text(acct.name.isEmpty ? acct.email : acct.name)
                                    .font(.ui(.subheadline, .semibold))
                                    .foregroundColor(palette.textPrimary)
                                    .lineLimit(1)
                                if acct.role == "owner" {
                                    Text(app.l10n.t("Propriétaire", "Owner"))
                                        .font(.ui(.caption2, .bold))
                                        .padding(.horizontal, 6).padding(.vertical, 2)
                                        .background(palette.accentSoft).foregroundColor(palette.accentText)
                                        .clipShape(Capsule())
                                }
                                if acct.online {
                                    Text(app.l10n.t("En ligne", "Online"))
                                        .font(.ui(.caption2, .semibold))
                                        .padding(.horizontal, 6).padding(.vertical, 2)
                                        .background(palette.success.opacity(0.18)).foregroundColor(palette.success)
                                        .clipShape(Capsule())
                                }
                                if acct.banned {
                                    Text(app.l10n.t("Banni", "Banned"))
                                        .font(.ui(.caption2, .bold))
                                        .padding(.horizontal, 6).padding(.vertical, 2)
                                        .background(palette.danger.opacity(0.2)).foregroundColor(palette.dangerText)
                                        .clipShape(Capsule())
                                }
                                Spacer()
                            }
                            Text(acct.email).font(.ui(.caption)).foregroundColor(palette.textMuted).lineLimit(1)
                            if acct.role != "owner" {
                                HStack(spacing: 12) {
                                    Button(acct.banned ? app.l10n.t("Débannir", "Unban") : app.l10n.t("Bannir", "Ban")) {
                                        Task { await store.toggleBan(app: app, account: acct) }
                                    }
                                    .font(.ui(.caption, .semibold))
                                    .foregroundColor(acct.banned ? palette.accent : palette.dangerText)
                                    .buttonStyle(.borderless)
                                    .disabled(store.busy)

                                    Button(app.l10n.t("Supprimer", "Delete")) {
                                        pendingDelete = acct
                                    }
                                    .font(.ui(.caption, .semibold))
                                    .foregroundColor(palette.dangerText)
                                    .buttonStyle(.borderless)
                                    .disabled(store.busy)
                                }
                            }
                        }
                        .padding(.vertical, 2)
                    }
                } header: {
                    Text(app.l10n.t("Base locale de ce VPS", "This VPS local database"))
                }
                .listRowBackground(palette.surface)
            } else if let err = store.error {
                Section {
                    Text(err).foregroundColor(palette.dangerText)
                    Button(app.l10n.t("Réessayer", "Retry")) { Task { await store.load(app: app, force: true) } }
                }
                .listRowBackground(palette.surface)
            } else {
                Section {
                    HStack { Spacer(); ProgressView().tint(palette.accent); Spacer() }
                }
                .listRowBackground(palette.surface)
            }
        }
        .listStyle(.insetGrouped)
        .scrollContentBackground(.hidden)
        .background(palette.bg)
        .searchable(text: $query, prompt: app.l10n.t("Pseudo ou e-mail", "Name or email"))
        .navigationTitle(app.l10n.t("Comptes locaux", "Local accounts"))
        .navigationBarTitleDisplayMode(.inline)
        .alert(
            app.l10n.t("Supprimer ce compte ?", "Delete this account?"),
            isPresented: Binding(get: { pendingDelete != nil }, set: { if !$0 { pendingDelete = nil } })
        ) {
            Button(app.l10n.cancel, role: .cancel) { pendingDelete = nil }
            Button(app.l10n.t("Supprimer", "Delete"), role: .destructive) {
                if let target = pendingDelete {
                    pendingDelete = nil
                    Task { await store.deleteAccount(app: app, account: target) }
                }
            }
        } message: {
            Text(app.l10n.t(
                "Supprime définitivement ce compte local de ton VPS et révoque toutes ses sessions.",
                "Permanently removes this local account from your VPS and revokes all of its sessions."
            ))
        }
        .task { await store.load(app: app) }
    }
}

struct HostingHealthSettingsView: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette
    @ObservedObject var store: HostingSettingsStore

    var body: some View {
        List {
            if let snap = store.snapshot {
                let h = snap.health
                Section(app.l10n.t("État du conteneur", "Container status")) {
                    HStack {
                        Circle().fill(palette.success).frame(width: 8, height: 8)
                        Text(app.l10n.t("Serveur en ligne", "Server online")).foregroundColor(palette.textPrimary)
                        Spacer()
                        Text("v\(snap.version)").font(.ui(.caption, .semibold)).foregroundColor(palette.textMuted)
                    }
                    statRow(app.l10n.t("En ligne", "Online"), "\(h.online)")
                    statRow(app.l10n.t("En vocal", "In voice"), "\(h.voice)")
                    statRow(app.l10n.t("Comptes locaux", "Local accounts"), "\(h.accounts)")
                    statRow(app.l10n.t("Moteur vocal", "Voice engine"), h.voiceReady ? "OK" : app.l10n.t("Hors ligne", "Offline"))
                }
                .listRowBackground(palette.surface)

                Section(app.l10n.t("Taille max par fichier", "Max upload size")) {
                    HStack(spacing: 6) {
                        ForEach([100, 500, 1024, 2048], id: \.self) { preset in
                            let label = preset >= 1024 ? "\(preset / 1024) GB" : "\(preset) MB"
                            Button(label) {
                                store.uploadLimitMb = "\(preset)"
                            }
                            .font(.ui(.caption, .semibold))
                            .buttonStyle(.bordered)
                            .tint(store.uploadLimitMb == "\(preset)" ? palette.accent : palette.textMuted)
                        }
                    }
                    HStack {
                        TextField("500", text: $store.uploadLimitMb)
                            .keyboardType(.numberPad)
                            .foregroundColor(palette.textPrimary)
                        Text("MB").foregroundColor(palette.textMuted)
                        Spacer()
                        Button(app.l10n.t("Enregistrer", "Save")) {
                            Task { await store.saveUploadLimit(app: app) }
                        }
                        .disabled(store.busy)
                    }
                }
                .listRowBackground(palette.surface)

                Section(app.l10n.t("Adresse & mise à jour Docker", "Address & Docker update")) {
                    copyItem(app.l10n.t("Adresse du serveur", "Server URL"), snap.url)
                    copyItem(app.l10n.t("Commande de mise à jour", "Update command"), snap.upgradeCommand)
                }
                .listRowBackground(palette.surface)
            } else if let err = store.error {
                Section {
                    Text(err).foregroundColor(palette.dangerText)
                    Button(app.l10n.t("Réessayer", "Retry")) { Task { await store.load(app: app, force: true) } }
                }
                .listRowBackground(palette.surface)
            } else {
                Section {
                    HStack { Spacer(); ProgressView().tint(palette.accent); Spacer() }
                }
                .listRowBackground(palette.surface)
            }
        }
        .listStyle(.insetGrouped)
        .scrollContentBackground(.hidden)
        .background(palette.bg)
        .navigationTitle(app.l10n.t("Santé & mise à jour", "Health & update"))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button {
                    Task { await store.load(app: app, force: true) }
                } label: {
                    Image(systemName: "arrow.clockwise")
                }
            }
        }
        .task { await store.load(app: app) }
    }

    private func statRow(_ label: String, _ value: String) -> some View {
        HStack {
            Text(label).foregroundColor(palette.textPrimary)
            Spacer()
            Text(value).foregroundColor(palette.textSecondary).font(.ui(.subheadline, .semibold))
        }
    }

    private func copyItem(_ title: String, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(title).font(.ui(.caption, .semibold)).foregroundColor(palette.textMuted)
                Spacer()
                Button(app.l10n.t("Copier", "Copy")) {
                    UIPasteboard.general.string = value
                    app.showToast(app.l10n.t("Copié", "Copied"))
                }
                .font(.ui(.caption, .semibold))
                .foregroundColor(palette.accent)
                .buttonStyle(.borderless)
            }
            Text(value)
                .font(.system(.caption, design: .monospaced))
                .foregroundColor(palette.textPrimary)
                .textSelection(.enabled)
        }
        .padding(.vertical, 2)
    }
}
