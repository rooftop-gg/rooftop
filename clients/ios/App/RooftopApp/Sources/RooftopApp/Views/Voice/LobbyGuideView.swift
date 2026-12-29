import SwiftUI

/// The guide of the Lobby, for its call and for its conversation. Hidden, it stays so on this phone until one asks for it again.
struct LobbyGuide: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette
    @Environment(\.verticalSizeClass) private var height
    @Environment(\.dynamicTypeSize) private var textSize
    @AppStorage("rooftop.ios.lobbyGuideHidden") private var hidden = false

    var inChat = false
    /// One writes, or reads further up: the messages have all the room.
    var away = false

    @State private var newRoom = false

    private var fits: Bool { !inChat || (!away && height != .compact && !textSize.isAccessibilitySize) }

    var body: some View {
        VStack(spacing: 0) {
            if fits {
                Group { if hidden { pill } else { guide } }
                    .padding(.horizontal, inChat ? 12 : 0)
                    .padding(.vertical, inChat ? 8 : 0)
            }
        }
        .sheet(isPresented: $newRoom) { NewRoomSheet(window: RoomWindow(kind: .voice)) }
    }

    private var pill: some View {
        Button { hide(false) } label: {
            HStack(spacing: 6) {
                star
                Text(app.l10n.t("Guide rapide du Lobby · Afficher", "Lobby quick guide · Show"))
                    .font(.ui(.caption, .medium))
                    .foregroundColor(palette.textSecondary)
            }
            .padding(.horizontal, 14)
            .frame(minHeight: 40)
            .background(palette.accent.opacity(0.09), in: Capsule())
            .overlay(Capsule().stroke(palette.accent.opacity(0.27), lineWidth: 1))
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityIdentifier("lobby-guide-show")
    }

    private var guide: some View {
        VStack(spacing: 0) {
            HStack(spacing: 6) {
                star
                Text(app.l10n.t("Bienvenue dans le Lobby", "Welcome to the Lobby"))
                    .font(.ui(.subheadline, .semibold))
                    .foregroundColor(palette.textPrimary)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityAddTraits(.isHeader)
                Button { hide(true) } label: {
                    Text(app.l10n.t("Masquer", "Hide"))
                        .font(.ui(.footnote, .medium))
                        .foregroundColor(palette.textMuted)
                        .padding(.horizontal, 14)
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("lobby-guide-hide")
            }
            .padding(.leading, 12)
            // Side by side, sliding: three cards take the height of one.
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    ForEach(LobbyCard.offered(mayMakeRooms: app.serverCaps?.manageChannels == true)) { card($0) }
                }
                .fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, 12)
            }
            .padding(.bottom, 12)
        }
        .background(palette.surface)
        .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).stroke(palette.accent.opacity(0.27), lineWidth: 1))
    }

    private func card(_ card: LobbyCard) -> some View {
        let said = words(card)
        return Button { open(card) } label: {
            VStack(alignment: .leading, spacing: 3) {
                Text(said.title).font(.ui(.footnote, .semibold)).foregroundColor(palette.textPrimary)
                Text(said.about).font(.ui(.caption)).foregroundColor(palette.textSecondary)
                Spacer(minLength: 0)
                Text(said.go).font(.ui(.caption, .semibold)).foregroundColor(palette.accentText)
            }
            .multilineTextAlignment(.leading)
            .padding(10)
            .frame(width: 216, alignment: .leading)
            .frame(maxHeight: .infinity)
            .background(palette.surfaceElevated, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(palette.border, lineWidth: 1))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("lobby-guide-\(card.rawValue)")
    }

    /// An ornament, which VoiceOver leaves out.
    private var star: some View {
        Text(verbatim: "✦").font(.ui(.footnote)).foregroundColor(palette.accentText).accessibilityHidden(true)
    }

    /// The words of the web and the desktop. The phones have no microphone test: the profile does not speak of one.
    private func words(_ card: LobbyCard) -> (title: String, about: String, go: String) {
        switch card {
        case .profile:
            return (app.l10n.t("Ton profil", "Your profile"),
                    app.l10n.t("Règle ta photo et ton pseudo.", "Set your avatar and name."),
                    app.l10n.t("Ouvrir mon profil →", "Open my profile →"))
        case .room:
            return (app.l10n.t("Privé ou Public", "Private or Public"),
                    app.l10n.t("Public : ouvert à tous. Privé : uniquement via ton lien.", "Public: open to everyone. Private: invite link only."),
                    app.l10n.t("+ Créer un salon →", "+ Create a room →"))
        case .feedback:
            return (app.l10n.t("Feedback vocal", "Voice feedback"),
                    app.l10n.t("Parle ou écris : on reçoit ton retour + screen et on te répond en DM.", "Speak or type: we get your note + screenshot and reply via DM."),
                    app.l10n.t("Envoyer un retour →", "Send feedback →"))
        }
    }

    private func hide(_ on: Bool) {
        withAnimation(.easeOut(duration: 0.2)) { hidden = on }
        count("toggle_guide")
    }

    private func open(_ card: LobbyCard) {
        count(card.rawValue)
        switch card {
        case .profile:
            app.showVoiceStage = false
            app.selectedTab = .profile
        case .room:
            newRoom = true
        case .feedback:
            app.openFeedbackWithSnapshot()
        }
    }

    private func count(_ detail: String) { app.api.countUse("ux_lobby_guide_action", detail: detail) }
}
