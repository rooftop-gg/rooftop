import SwiftUI

/// The big card of the home (`src/app/shell/hero.ts`): the live room of one's friends, else whom to call and what to open.
struct HomeHero: View {
    @EnvironmentObject private var app: AppModel
    let room: HomeRoom?
    /// The friends who are there and not in voice.
    let free: [Person]
    let onOpen: (HomeRoom) -> Void
    let onAddServer: () -> Void
    /// Opens the « New room » window. It is the page's own: this card changes when a room comes alive or the connection drops.
    let onName: () -> Void

    private var canCreate: Bool { app.serverConnected && app.serverCaps?.manageChannels == true }
    private var inRoom: Bool { app.voice.session.map { !$0.isHome } ?? false }

    var body: some View {
        VStack(spacing: 12) {
            if let room {
                LiveHero(room: room, onOpen: { onOpen(room) })
                if canCreate && !inRoom && !free.isEmpty { FreeFriendsCard(free: free) }
            } else if !app.friends.contains(where: { $0.official != true && $0.id != RooftopConfig.supportBotID }) {
                if app.homeConnected { NoFriendHero(canCreate: canCreate, onName: onName, onAddServer: onAddServer) }
            } else if canCreate || !free.isEmpty {
                LaunchHero(free: free, canCreate: canCreate, onName: onName)
            }
        }
    }
}

private let shownCalls = 3

/// « Anna, Theo and Zoe », the first friends who are free.
private func freeNames(_ free: [Person], _ l10n: L10n) -> String {
    HomeRoom.list(free.prefix(shownCalls).map(\.homeName), l10n.t("et", "and"))
}

private struct HeroCard<Content: View>: View {
    @Environment(\.rooftopPalette) private var palette
    var live = false
    @ViewBuilder let content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: 12) { content }
            .padding(16)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(palette.surface, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).stroke(live ? palette.success.opacity(0.4) : palette.border, lineWidth: 1))
            .padding(.horizontal, 16)
    }
}

private struct HeroTitle: View {
    @Environment(\.rooftopPalette) private var palette
    let title: String
    let about: String

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).font(.ui(.headline, .bold)).foregroundColor(palette.textPrimary).accessibilityAddTraits(.isHeader)
            Text(about).font(.ui(.footnote)).foregroundColor(palette.textSecondary)
        }
        .fixedSize(horizontal: false, vertical: true)
    }
}

private struct HeroTrouble: View {
    @Environment(\.rooftopPalette) private var palette
    let words: String?

    var body: some View {
        if let words { Text(words).font(.ui(.footnote)).foregroundColor(palette.dangerText) }
    }
}

/// The live room one is in, or where one's friends are. A tap reads it, the button joins it.
private struct LiveHero: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette
    let room: HomeRoom
    let onOpen: () -> Void

    var body: some View {
        HeroCard(live: true) {
            Button(action: onOpen) { about }
                .buttonStyle(.plain)
            HomeJoinButton(label: label, wide: true) { app.joinHome(room) }
        }
    }

    private var label: String {
        if room.mine { return app.l10n.t("Revenir", "Return") }
        return room.stream ? app.l10n.t("Regarder & rejoindre", "Watch & join") : app.l10n.join
    }

    private var inside: String {
        let count = app.l10n.t("{0} en vocal", "{0} in voice").filled("\(room.count)")
        guard room.friends > 0 else { return count }
        return "\(count) · \(room.friends == 1 ? app.l10n.t("1 ami dedans", "1 friend inside") : app.l10n.t("{0} amis dedans", "{0} friends inside").filled("\(room.friends)"))"
    }

    private var names: String {
        let shown = room.people.prefix(4).map(\.name)
        let more = room.count - shown.count
        return more > 0 ? "\(shown.joined(separator: ", ")) +\(more)" : HomeRoom.list(shown, app.l10n.t("et", "and"))
    }

    private var about: some View {
        let ink = room.stream ? palette.dangerText : palette.success
        return VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 6) {
                Circle().fill(ink).frame(width: 8, height: 8)
                Text(room.stream ? app.l10n.t("STREAM EN DIRECT", "LIVE STREAM") : app.l10n.t("EN DIRECT", "LIVE NOW"))
                    .font(.ui(.caption, .bold)).foregroundColor(ink).fixedSize()
                Text(inside).font(.ui(.caption)).foregroundColor(palette.textSecondary).lineLimit(1)
                Spacer(minLength: 0)
                if room.mentions > 0 {
                    Text("@\(room.mentions)")
                        .font(.ui(.caption2, .bold)).foregroundColor(.white)
                        .padding(.horizontal, 7).padding(.vertical, 2)
                        .background(palette.danger, in: Capsule())
                }
            }
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Text(room.name).font(.ui(.title3, .bold)).foregroundColor(palette.textPrimary).lineLimit(1)
                    if room.closed {
                        Image(systemName: "lock.fill").font(.icon(.caption, .semibold)).foregroundColor(palette.textSecondary)
                            .accessibilityLabel(app.l10n.t("Salon privé", "Private room"))
                    }
                }
                Text([room.server, room.topic].filter { !$0.isEmpty }.joined(separator: " · "))
                    .font(.ui(.footnote)).foregroundColor(palette.textSecondary).lineLimit(1)
            }
            HStack(spacing: 10) {
                HStack(spacing: -8) {
                    ForEach(Array(room.people.prefix(6).enumerated()), id: \.offset) { _, one in
                        RooftopAvatarView(name: one.name, avatarID: one.avatar, serverBase: app.spaceBaseURL(for: room.slug), isHome: false, size: 28)
                    }
                }
                .accessibilityHidden(true)
                Text(names).font(.ui(.footnote)).foregroundColor(palette.textSecondary).lineLimit(1)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
    }
}

/// Joins a voice room, or goes back to the one one is in.
struct HomeJoinButton: View {
    @Environment(\.rooftopPalette) private var palette
    let label: String
    var wide = false
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Text(label)
                .font(.ui(wide ? .subheadline : .caption, .semibold))
                .foregroundColor(.white)
                .lineLimit(1)
                .padding(.horizontal, 12)
                .padding(.vertical, 7)
                .frame(maxWidth: wide ? .infinity : nil, minHeight: wide ? 48 : 44)
                .background(palette.success, in: Capsule())
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

/// Under a live room one is not in: the friends who are free, and a room for them.
private struct FreeFriendsCard: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette
    let free: [Person]
    @State private var busy = false
    @State private var why: String?

    var body: some View {
        let names = freeNames(free, app.l10n)
        HeroCard {
            Text((free.count == 1
                ? app.l10n.t("{0} est dispo : lancer un salon ensemble ?", "{0} is free: start a room together?")
                : app.l10n.t("{0} sont dispo : lancer un salon ensemble ?", "{0} are free: start a room together?")).filled(names))
                .font(.ui(.subheadline)).foregroundColor(palette.textPrimary).fixedSize(horizontal: false, vertical: true)
            HeroTrouble(words: why)
            CardButton(app.l10n.t("Lancer un salon", "Start a room"), "plus", .main, busy: busy) {
                busy = true
                Task {
                    let name = free.count == 1 ? app.l10n.t("Salon avec {0}", "Room with {0}").filled(names) : app.l10n.t("Salon entre amis", "Friends room")
                    why = await app.launchRoom(RoomDraft(kind: .voice, name: name))
                    busy = false
                }
            }
        }
    }
}

/// Nobody one knows is in voice: call a friend who is there, or open a room on the server on screen.
private struct LaunchHero: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette
    let free: [Person]
    let canCreate: Bool
    let onName: () -> Void
    @State private var busy = false
    @State private var why: String?

    var body: some View {
        HeroCard {
            HeroTitle(title: title, about: about)
            if !free.isEmpty {
                chips {
                    ForEach(free.prefix(shownCalls)) { friend in
                        chip(app.l10n.t("Appeler {0}", "Call {0}").filled(friend.homeName), "phone.fill", face: friend) { app.call(friend) }
                    }
                }
            }
            if canCreate {
                // The room is made on the server one is on: it is named.
                Text(app.serverInfo.name).font(.ui(.footnote, .semibold)).foregroundColor(palette.textMuted).lineLimit(1)
                chips {
                    chip(app.l10n.t("Nom personnalisé…", "Custom name…"), "plus", main: true, action: onName)
                    ForEach(starters, id: \.name) { one in
                        chip(one.name, "speaker.wave.2.fill") { start(one.name, one.topic) }
                    }
                }
                HeroTrouble(words: why)
            }
        }
    }

    private var title: String {
        let l10n = app.l10n
        if canCreate && free.isEmpty { return l10n.t("Lance un salon en un clic", "Start a room in one click") }
        let said: String
        if canCreate {
            said = free.count == 1
                ? l10n.t("{0} est dispo · Lance un salon", "{0} is online · Start a room")
                : l10n.t("{0} sont dispo · Lance un salon", "{0} are online · Start a room")
        } else {
            said = free.count == 1 ? l10n.t("{0} est dispo", "{0} is online") : l10n.t("{0} sont dispo", "{0} are online")
        }
        return said.filled(freeNames(free, l10n))
    }

    private var about: String {
        if !canCreate { return app.l10n.t("Personne en vocal pour le moment. Appelle un ami pour lancer la conversation.", "Quiet right now. Call a friend to get talking.") }
        return free.isEmpty
            ? app.l10n.t("Personne en vocal pour le moment. Choisis une idée ou ouvre un salon pour tes amis.", "Quiet right now. Pick a vibe or open a room for your friends.")
            : app.l10n.t("Tes amis sont en ligne mais personne n'est encore en vocal. Ouvre un salon en un clic pour les rassembler.", "Your friends are online and free. Open a room in one click to hang out.")
    }

    private var starters: [(name: String, topic: String)] {
        [
            ("Chill", app.l10n.t("Discussion détendue", "Casual hangout")),
            ("Gaming", app.l10n.t("On lance une game", "Queueing up")),
            ("Watch party", app.l10n.t("Partage d'écran en direct", "Live screen share")),
            ("Build", app.l10n.t("Session focus & code", "Focus & build session"))
        ]
    }

    private func start(_ name: String, _ topic: String) {
        guard !busy else { return }
        busy = true
        Task {
            why = await app.launchRoom(RoomDraft(kind: .voice, name: name, topic: topic), reuse: true)
            busy = false
        }
    }

    private func chips(@ViewBuilder _ content: () -> some View) -> some View {
        ScrollView(.horizontal, showsIndicators: false) { HStack(spacing: 8) { content() } }
    }

    private func chip(_ label: String, _ symbol: String, face: Person? = nil, main: Bool = false, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 6) {
                if let face { RooftopAvatarView(name: face.homeName, avatarID: face.avatar, isHome: true, colorHex: face.color, size: 24) }
                Image(systemName: symbol).font(.icon(.footnote, .semibold))
                Text(label).font(.ui(.subheadline, .semibold)).lineLimit(1)
            }
            .foregroundColor(main ? .white : palette.textPrimary)
            .padding(.horizontal, 14)
            .frame(minHeight: 44)
            .background(main ? palette.accent : palette.surfaceHighlight, in: Capsule())
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

/// No friend yet: a private voice room whose link is copied, or a server to join.
private struct NoFriendHero: View {
    @EnvironmentObject private var app: AppModel
    let canCreate: Bool
    let onName: () -> Void
    let onAddServer: () -> Void
    @State private var busy = false
    @State private var why: String?

    var body: some View {
        let invite = app.l10n.t("Invite un ami en vocal", "Invite a friend to voice")
        HeroCard {
            HeroTitle(title: invite, about: app.l10n.t("Un clic ouvre un salon privé en vocal et copie le lien d'invitation Web.", "One click opens a private voice room and copies the Web invite link."))
            HeroTrouble(words: why)
            CardButton(invite, "waveform", .main, busy: busy) {
                busy = true
                why = nil
                app.api.countUse("ux_feed_action", detail: "zero_friend_voice")
                Task {
                    why = await app.launchQuickVoice()
                    busy = false
                }
            }
            .accessibilityValue(busy ? app.l10n.t("Création…", "Creating…") : "")
            CardButton(app.l10n.t("Rejoindre ou créer un serveur", "Join or create a server"), "globe") {
                app.api.countUse("ux_feed_action", detail: "zero_friend_server")
                onAddServer()
            }
            if canCreate { CardButton(app.l10n.t("Nom personnalisé…", "Custom name…"), "plus", action: onName) }
        }
    }
}
