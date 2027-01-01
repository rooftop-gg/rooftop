import SwiftUI
import UIKit

public struct ProfileView: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette

    #if DEBUG
    @State private var showLoot = ProcessInfo.processInfo.environment["ROOFTOP_DEBUG_ROUTE"]?.hasPrefix("loot") == true
    #endif

    public init() {}

    public var body: some View {
        NavigationStack {
            List {
                if app.onOwnServersOnly {
                    Section {
                        Button {
                            app.askRooftopSignIn()
                        } label: {
                            Label {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(app.l10n.t("Se connecter à rooftop.gg", "Sign in to rooftop.gg"))
                                    Text(app.l10n.t("Serveurs auto-hébergés uniquement", "Self-hosted servers only"))
                                        .font(.ui(.caption))
                                        .foregroundColor(palette.textMuted)
                                }
                            } icon: {
                                Image(systemName: "person.crop.circle.badge.plus")
                            }
                        }
                    }
                    .listRowBackground(palette.surface)
                } else {
                    ProfileCard()
                    drops
                }

                // Grouped Native Settings (fixes Solix's cluttered all-in-one profile page!)
                Section(app.l10n.t("Réglages", "Settings")) {
                    NavigationLink {
                        AppearanceSettingsView()
                    } label: {
                        HStack {
                            Label(app.l10n.t("Apparence et langue", "Appearance & language"), systemImage: "paintbrush.fill")
                            Spacer()
                            Text(app.lang.nativeName)
                                .font(.ui(.subheadline))
                                .foregroundColor(palette.textMuted)
                                .lineLimit(1)
                        }
                    }

                    NavigationLink {
                        AudioSettingsView()
                    } label: {
                        Label(app.l10n.t("Audio & Vocal", "Audio & Voice"), systemImage: "waveform")
                    }

                    if !app.onOwnServersOnly {
                        NavigationLink {
                            NotificationSettingsView()
                        } label: {
                            Label(app.l10n.notifications, systemImage: "bell.badge.fill")
                        }

                        NavigationLink {
                            AccountSettingsView()
                        } label: {
                            Label {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(app.l10n.t("Compte", "Account"))
                                    Text(app.l10n.t("Connexion, confidentialité, appareils", "Sign-in, privacy, devices"))
                                        .font(.ui(.caption))
                                        .foregroundColor(palette.textMuted)
                                }
                            } icon: {
                                Image(systemName: "lock.fill")
                            }
                        }
                    }
                }
                .listRowBackground(palette.surface)

                // Support, Feedback & What's New
                Section {
                    if !app.onOwnServersOnly {
                        Button {
                            app.openFeedbackWithSnapshot()
                        } label: {
                            HStack {
                                Label(app.l10n.sendFeedback, systemImage: "exclamationmark.bubble.fill")
                                Spacer()
                                if !app.store.feedbackDraft.isEmpty {
                                    Text(app.l10n.t("Brouillon", "Draft"))
                                        .font(.ui(.caption2, .semibold))
                                        .foregroundColor(palette.accent)
                                }
                            }
                        }
                    }

                    Button {
                        app.showWhatsNew = true
                    } label: {
                        Label(app.l10n.whatsNew, systemImage: "sparkles")
                    }

                    if app.appUpdateStatus.hasUpdate {
                        Button {
                            app.openAppStoreForUpdate()
                        } label: {
                            HStack {
                                Label(app.l10n.t("Mise à jour disponible", "Update available"), systemImage: "arrow.down.circle.fill")
                                    .foregroundColor(palette.accent)
                                Spacer()
                                Text("Rooftop \(app.appUpdateStatus.latestVersion)")
                                    .font(.ui(.caption, .semibold))
                                    .foregroundColor(palette.accent)
                            }
                        }
                    }
                }
                .listRowBackground(palette.surface)

                // Always-readable integer version (per app skill standard)
                Section {
                    HStack {
                        Spacer()
                        Text("Rooftop \(RooftopConfig.appVersionString)")
                            .font(.ui(.caption2))
                            .foregroundColor(palette.textMuted)
                    }
                }
                .listRowBackground(Color.clear)
            }
            .listStyle(.insetGrouped)
            .scrollContentBackground(.hidden)
            .screenGround()
            .safeAreaInset(edge: .bottom) {
                if app.voice.session != nil { Color.clear.frame(height: 64) }
            }
            #if DEBUG
            .navigationDestination(isPresented: $showLoot) { DropsInventoryView() }
            #endif
            .navigationDestination(isPresented: $app.openDevicesFromAlert) { AccountSettingsView() }
            .navigationTitle(app.l10n.tabProfile)
        }
    }

    // Gifts / Drops & Badges entry
    private var drops: some View {
        Section {
            NavigationLink {
                DropsInventoryView()
            } label: {
                HStack(spacing: 12) {
                    if let crateImg = RooftopAssets.uiImage(named: "lootbox-closed") {
                        Image(uiImage: crateImg)
                            .resizable()
                            .scaledToFit()
                            .frame(width: 26, height: 26)
                    } else {
                        Image(systemName: "gift.fill")
                            .foregroundColor(Color(hex: 0xF59E0B))
                            .frame(width: 24)
                    }
                    Text(app.l10n.dropsAndBadges)
                        .foregroundColor(palette.textPrimary)
                    Spacer()
                    if app.inventory.unopenedCount > 0 {
                        Text("\(app.inventory.unopenedCount)")
                            .font(.ui(.caption, .bold))
                            .foregroundColor(.white)
                            .padding(.horizontal, 8)
                            .padding(.vertical, 2)
                            .background(Color(hex: 0xF59E0B), in: Capsule())
                    } else {
                        Text("\(app.inventory.badges.count)")
                            .font(.ui(.caption))
                            .foregroundColor(palette.textMuted)
                    }
                }
            }
        }
        .listRowBackground(palette.surface)
    }
}

private struct AudioSettingsView: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette
    @State private var speakerDefault = true
    @State private var allowVoiceInClips = true

    var body: some View {
        List {
            Toggle(app.l10n.t("Haut-parleur par défaut en vocal", "Default to speaker in voice calls"), isOn: $speakerDefault)
                .onChange(of: speakerDefault) { val in
                    app.store.speakerDefault = val
                }
                .listRowBackground(palette.surface)
            VStack(alignment: .leading, spacing: 6) {
                SoundboxVolume(box: app.soundbox)
                Text(app.l10n.t("Clips partagés par tes amis en vocal ou en DM.", "Clips played by friends in voice rooms or DMs."))
                    .font(.ui(.footnote))
                    .foregroundColor(palette.textMuted)
            }
            .listRowBackground(palette.surface)
            CameraQualityPicker()
                .listRowBackground(palette.surface)

            Section {
                Toggle(app.l10n.t("Autoriser ma voix dans les enregistrements et clips", "Allow my voice in recordings and clips"), isOn: $allowVoiceInClips)
                    .onChange(of: allowVoiceInClips) { val in
                        app.store.allowVoiceInClips = val
                        app.voice.resyncVoiceState()
                    }
                    .listRowBackground(palette.surface)
            } footer: {
                Text(app.l10n.t("Si désactivé, votre voix est exclue des enregistrements et clips des autres membres.", "When off, your voice is excluded from other members' recordings and clips."))
                    .font(.ui(.caption))
                    .foregroundColor(palette.textMuted)
            }
        }
        .scrollContentBackground(.hidden)
        .screenGround()
        .navigationTitle(app.l10n.t("Audio & Vocal", "Audio & Voice"))
        .onAppear {
            speakerDefault = app.store.speakerDefault
            allowVoiceInClips = app.store.allowVoiceInClips
        }
    }
}

private struct NotificationSettingsView: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette
    @State private var showText = true

    var body: some View {
        List {
            Section {
                Toggle(app.l10n.t("Afficher l'aperçu des messages", "Show message previews"), isOn: $showText)
                    .onChange(of: showText) { val in
                        app.store.pushShowText = val
                        app.registerPushIfReady()
                    }
                Button(app.l10n.t("Activer les notifications iOS", "Enable iOS notifications")) {
                    app.push.requestAuthorization()
                }
                Button(app.l10n.t("Envoyer une notification de test", "Send test notification")) {
                    app.homeSocket.sendTestPush()
                }
                Button(app.l10n.t("Réglages système iOS", "Open iOS Settings")) {
                    app.push.openSystemNotificationSettings()
                }
            }
            .listRowBackground(palette.surface)
        }
        .scrollContentBackground(.hidden)
        .screenGround()
        .navigationTitle(app.l10n.notifications)
        .onAppear { showText = app.store.pushShowText }
    }
}

public struct E2eeVaultSheet: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette
    @Environment(\.dismiss) private var dismiss

    public init() {}

    public var body: some View {
        NavigationStack {
            List {
                E2eeVaultSections()
            }
            .scrollContentBackground(.hidden)
            .background(palette.bg)
            .navigationTitle(app.l10n.t("Coffre de clés E2EE", "E2EE Key Vault"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button(app.l10n.done) { dismiss() }
                }
            }
        }
    }
}

struct E2eeVaultSections: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette

    @State private var revealKey = false
    @State private var recoveryInput = ""
    @State private var vaultError: String?
    @State private var showResetConfirm = false

    private var stateColor: Color {
        switch app.e2eeVaultState {
        case "ready": return palette.success
        case "locked": return palette.warning
        default: return palette.textMuted
        }
    }

    private var stateLabel: String {
        switch app.e2eeVaultState {
        case "ready": return app.l10n.t("Déverrouillé", "Unlocked")
        case "locked": return app.l10n.t("Verrouillé", "Locked")
        default: return app.l10n.t("Initialisation…", "Initializing…")
        }
    }

    var body: some View {
        Section {
            VStack(alignment: .leading, spacing: 8) {
                HStack {
                    Label(app.l10n.t("Coffre de clés E2EE", "E2EE Key Vault"), systemImage: "lock.shield.fill")
                        .font(.ui(.subheadline, .semibold))
                        .foregroundColor(palette.textPrimary)
                    Spacer()
                    Text(stateLabel)
                        .font(.ui(.caption2, .bold))
                        .foregroundColor(stateColor)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 3)
                        .background(stateColor.opacity(0.16), in: Capsule())
                }
                Text(
                    app.l10n.t(
                        "Les appels vocaux et vidéo sont chiffrés en post-quantique sur serveurs compatibles (OpenMLS X-Wing). Tes discussions chiffrées optionnelles et salons privés chiffrés utilisent ce coffre zéro-connaissance.",
                        "Voice and video calls are post-quantum encrypted on compatible servers (OpenMLS X-Wing). Opt-in encrypted DMs and encrypted private channels use this zero-knowledge vault."
                    )
                )
                .font(.ui(.caption))
                .foregroundColor(palette.textSecondary)
            }
            .padding(.vertical, 4)

            if let key = app.e2eeRecoveryKey, !key.isEmpty {
                VStack(alignment: .leading, spacing: 8) {
                    HStack {
                        Text(app.l10n.t("Clé de récupération", "Recovery Key"))
                            .font(.ui(.caption, .semibold))
                            .foregroundColor(palette.textSecondary)
                        Spacer()
                        Button(revealKey ? app.l10n.t("Masquer", "Hide") : app.l10n.t("Afficher", "Reveal")) {
                            revealKey.toggle()
                        }
                        .font(.ui(.caption, .semibold))
                    }
                    Text(revealKey ? key : "•••••-•••••-•••••-•••••-•••••-•••••-•••••")
                        .font(.system(.caption, design: .monospaced))
                        .foregroundColor(palette.textPrimary)
                        .textSelection(.enabled)
                    Button {
                        UIPasteboard.general.string = key
                        app.showToast(app.l10n.t("Clé de récupération copiée", "Recovery key copied"))
                    } label: {
                        Label(app.l10n.t("Copier la clé de récupération", "Copy recovery key"), systemImage: "doc.on.doc")
                            .font(.ui(.subheadline, .medium))
                    }
                }
                .padding(.vertical, 4)
            }

            if app.e2eeVaultState == "locked" {
                VStack(alignment: .leading, spacing: 8) {
                    HStack(spacing: 8) {
                        TextField(
                            app.l10n.t("Colle ta clé de récupération (55 caractères)", "Paste your recovery key (55 chars)"),
                            text: $recoveryInput
                        )
                        .font(.system(.caption, design: .monospaced))
                        .textInputAutocapitalization(.characters)
                        .autocorrectionDisabled()
                        PasteButton(payloadType: String.self) { strings in
                            if let first = strings.first?.trimmingCharacters(in: .whitespacesAndNewlines), !first.isEmpty {
                                recoveryInput = first
                            }
                        }
                        .labelStyle(.iconOnly)
                        .buttonBorderShape(.capsule)
                    }
                    if let err = vaultError {
                        Text(err)
                            .font(.ui(.caption))
                            .foregroundColor(palette.dangerText)
                    }
                    Button {
                        vaultError = nil
                        switch app.unlockE2eeVault(recoveryKey: recoveryInput) {
                        case .success:
                            recoveryInput = ""
                        case .failure(let err):
                            vaultError = err.localizedDescription
                        }
                    } label: {
                        Label(app.l10n.t("Déverrouiller le coffre", "Unlock vault"), systemImage: "key.fill")
                            .font(.ui(.subheadline, .semibold))
                    }
                    .disabled(recoveryInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
                .padding(.vertical, 4)
            }

            Button(role: .destructive) {
                showResetConfirm = true
            } label: {
                Label(app.l10n.t("Réinitialiser le coffre de clés", "Reset key vault"), systemImage: "arrow.counterclockwise")
            }
        } header: {
            Text(app.l10n.t("Chiffrement post-quantique", "Post-Quantum Encryption"))
        }
        .listRowBackground(palette.surface)
        .confirmationDialog(
            app.l10n.t(
                "Réinitialiser le coffre ? Une nouvelle clé de récupération sera créée pour les prochains messages chiffrés.",
                "Reset key vault? A new recovery key will be created for future encrypted messages."
            ),
            isPresented: $showResetConfirm,
            titleVisibility: .visible
        ) {
            Button(app.l10n.t("Réinitialiser le coffre", "Reset key vault"), role: .destructive) {
                if case .failure(let err) = app.resetE2eeVault() {
                    vaultError = err.localizedDescription
                }
            }
            Button(app.l10n.cancel, role: .cancel) {}
        }
    }
}
