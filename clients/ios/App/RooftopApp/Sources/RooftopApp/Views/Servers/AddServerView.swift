import SwiftUI
import UIKit

/// Every way to a server, on one page: the same parts, in the same order, as Android's (`AddServerScreen.kt`).
struct AddServerView: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette
    @Environment(\.dismiss) private var dismiss

    var onOpenDiscover: (() -> Void)? = nil

    @State private var launching = false
    @State private var voiceError: String?

    @State private var name = ""
    @State private var isPrivate = true
    @State private var creating = false
    @State private var createError: String?

    @State private var link = ""
    @State private var joining = false
    @State private var joinError: String?
    @State private var joinTask: Task<Void, Never>?
    @State private var selfHostPassword = ""
    @State private var selfHostPasswordError: String?

    private var mayCreate: Bool { !creating && name.trimmingCharacters(in: .whitespacesAndNewlines).count >= 2 }
    private var linkFilled: Bool { !link.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    var body: some View {
        List {
            voice
            create
            join
            if onOpenDiscover != nil {
                discoverShortcut
            }
        }
        .listStyle(.insetGrouped)
        .scrollContentBackground(.hidden)
        .scrollDismissesKeyboard(.interactively)
        .screenGround()
        .navigationTitle(app.l10n.t("Ajouter un serveur", "Add a server"))
        .navigationBarTitleDisplayMode(.inline)
        .safeAreaInset(edge: .bottom) {
            if app.voice.session != nil { Color.clear.frame(height: 64) }
        }
        .onDisappear {
            joinTask?.cancel()
            joinTask = nil
        }
    }

    // MARK: - Parts

    private var voice: some View {
        Section {
            Button {
                launching = true
                voiceError = nil
                Task {
                    voiceError = await app.launchQuickVoice()
                    launching = false
                    if voiceError == nil { dismiss() }
                }
            } label: {
                HStack(spacing: 14) {
                    Image(systemName: "waveform")
                        .font(.icon(size: 19, weight: .semibold))
                        .foregroundColor(palette.accent)
                        .frame(width: 26)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(app.l10n.t("Lancer un salon vocal", "Start a voice room"))
                            .font(.ui(.body, .medium))
                            .foregroundColor(palette.textPrimary)
                        Text(app.l10n.t("Salon privé, le lien à partager est copié", "Private room, the link to share is copied"))
                            .font(.ui(.footnote))
                            .foregroundColor(palette.textMuted)
                    }
                    Spacer(minLength: 8)
                    if launching {
                        ProgressView().tint(palette.accent)
                    } else {
                        Image(systemName: "chevron.right").font(.icon(size: 13, weight: .semibold)).foregroundColor(palette.textMuted)
                    }
                }
            }
            .disabled(launching)
            if let voiceError { refused(voiceError) }
        }
        .listRowBackground(palette.surface)
    }

    private var create: some View {
        Section(app.l10n.createServer) {
            TextField(app.l10n.t("Nom du serveur", "Server name"), text: $name)
                .foregroundColor(palette.textPrimary)
                .submitLabel(.done)
                .onSubmit { if mayCreate { makeServer() } }
                .onChange(of: name) { now in
                    createError = nil
                    if now.count > ServerText.nameMax { name = String(now.prefix(ServerText.nameMax)) }
                }
            Toggle(app.l10n.t("Privé, sur invitation", "Private, invite only"), isOn: $isPrivate)
                .foregroundColor(palette.textPrimary)
                .tint(palette.accent)
                .disabled(creating)
            Button(action: makeServer) {
                HStack {
                    Text(creating ? app.l10n.t("Création…", "Creating…") : app.l10n.t("Créer", "Create"))
                        .font(.ui(.body, .semibold))
                        .foregroundColor(mayCreate ? palette.accent : palette.textMuted)
                    Spacer()
                    if creating { ProgressView().tint(palette.accent) }
                }
            }
            .disabled(!mayCreate)
            if let createError { refused(createError) }
        }
        .listRowBackground(palette.surface)
    }

    private var join: some View {
        Section(app.l10n.join) {
            HStack(spacing: 12) {
                Image(systemName: "link")
                    .font(.icon(size: 16, weight: .semibold))
                    .foregroundColor(palette.accent)
                    .frame(width: 26)
                TextField(app.l10n.t("Lien d'invitation ou adresse d'un serveur", "Invite link or server address"), text: $link)
                    .foregroundColor(palette.textPrimary)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .keyboardType(.URL)
                    .submitLabel(.go)
                    .disabled(joining)
                    .onSubmit { if linkFilled && !joining { joinByInvite() } }
                    .onChange(of: link) { _ in joinError = nil }
                if joining {
                    ProgressView().tint(palette.accent)
                } else if linkFilled {
                    SettingsAct(label: app.l10n.join, action: joinByInvite)
                } else {
                    // The system's own button: it hands over the clipboard without asking first.
                    PasteButton(payloadType: String.self) { strings in
                        guard let first = strings.first?.trimmingCharacters(in: .whitespacesAndNewlines), !first.isEmpty else { return }
                        Task { @MainActor in link = first }
                    }
                    .labelStyle(.titleOnly)
                    .buttonBorderShape(.capsule)
                    .controlSize(.small)
                    .tint(palette.accent)
                }
            }
            if let pending = app.pendingSelfHostPassword {
                VStack(alignment: .leading, spacing: 8) {
                    Text("\(pending.name) · \(AddServer.customServerHost(pending.base))")
                        .font(.ui(.footnote, .medium))
                        .foregroundColor(palette.textSecondary)
                        .lineLimit(1)
                    HStack(spacing: 10) {
                        SecureField(app.l10n.t("Mot de passe du serveur", "Server password"), text: $selfHostPassword)
                            .foregroundColor(palette.textPrimary)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .submitLabel(.go)
                            .onSubmit { submitSelfHostPassword() }
                            .onChange(of: selfHostPassword) { _ in selfHostPasswordError = nil }
                        SettingsAct(label: app.l10n.t("Se connecter", "Connect"), action: submitSelfHostPassword)
                        Button(app.l10n.cancel) {
                            selfHostPassword = ""
                            selfHostPasswordError = nil
                            app.cancelSelfHostPassword()
                        }
                        .font(.ui(.subheadline))
                        .foregroundColor(palette.textMuted)
                        .buttonStyle(.plain)
                    }
                    if let err = selfHostPasswordError ?? pending.error {
                        refused(err)
                    }
                }
                .padding(.vertical, 4)
            }
            if let joinError { refused(joinError) }
        }
        .listRowBackground(palette.surface)
    }

    private var discoverShortcut: some View {
        Section {
            Button {
                onOpenDiscover?()
            } label: {
                HStack(spacing: 12) {
                    Image(systemName: "globe")
                        .font(.icon(size: 18, weight: .semibold))
                        .foregroundColor(palette.accent)
                        .frame(width: 26)
                    Text(app.l10n.t("Parcourir les serveurs publics", "Browse public servers"))
                        .font(.ui(.body, .medium))
                        .foregroundColor(palette.textPrimary)
                    Spacer(minLength: 8)
                    Text("/list")
                        .font(.system(size: 11, weight: .semibold, design: .monospaced))
                        .foregroundColor(palette.accent)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .background(palette.surfaceElevated, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                    Image(systemName: "chevron.right")
                        .font(.icon(size: 13, weight: .semibold))
                        .foregroundColor(palette.textMuted)
                }
            }
        }
        .listRowBackground(palette.surface)
    }

    private func refused(_ text: String) -> some View {
        Text(text).font(.ui(.footnote)).foregroundColor(palette.dangerText)
    }

    // MARK: - Acts

    private func makeServer() {
        creating = true
        createError = nil
        Task {
            createError = await app.createServer(name: name.trimmingCharacters(in: .whitespacesAndNewlines), isPrivate: isPrivate)
            creating = false
            if createError == nil { dismiss() }
        }
    }

    private func joinByInvite() {
        guard !joining && linkFilled else { return }
        joining = true
        joinError = nil
        let typed = link
        joinTask?.cancel()
        joinTask = Task {
            let outcome = await app.joinServer(typed)
            guard !Task.isCancelled else { return }
            joining = false
            joinTask = nil
            switch outcome {
            case .joined:
                selfHostPassword = ""
                selfHostPasswordError = nil
                dismiss()
            case .needsPassword:
                selfHostPassword = ""
                selfHostPasswordError = nil
            case .invalid:
                joinError = app.l10n.t("Lien d'invitation invalide (ex. rooftop.gg/i/mon-serveur).", "Invalid invite link (e.g. rooftop.gg/i/my-server).")
            case .notFound:
                joinError = app.l10n.t("Aucun serveur Rooftop détecté à cette adresse.", "No Rooftop server found at that address.")
            }
        }
    }

    private func submitSelfHostPassword() {
        let err = app.submitSelfHostPassword(selfHostPassword)
        if let err {
            selfHostPasswordError = err
        } else {
            selfHostPassword = ""
            selfHostPasswordError = nil
            dismiss()
        }
    }
}
