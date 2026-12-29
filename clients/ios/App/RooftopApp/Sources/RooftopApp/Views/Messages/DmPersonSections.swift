import SwiftUI
import UIKit

/// What a conversation between two knows of the other, and what can be done together (`src/app/chat/dm-info.ts`).
struct DmTogetherSection: View {
    let friend: Person
    /// Closes the window, then does it.
    let leave: (@escaping () -> Void) -> Void
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette
    @State private var picking = false
    @State private var asked: Set<String> = []
    @State private var note = ""
    @FocusState private var writing: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if let there = DmTogether.roomToJoin(friend, voiceRoom: app.voice.session?.targetID) {
                CardButton([app.l10n.join, there.room].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · "), "speaker.wave.2.fill", .main) {
                    leave { if !app.goToServer(there.base, room: there), let url = URL(string: there.base) { UIApplication.shared.open(url) } }
                }
                .accessibilityIdentifier("dm-join")
            }
            if let live = app.liveRoom {
                let done = asked.contains(live.id)
                CardButton(done ? invited : app.l10n.t("Inviter dans {0}", "Invite to {0}").replacingOccurrences(of: "{0}", with: live.name), done ? "checkmark" : "person.badge.plus") { invite(live) }
                    .disabled(done)
            } else if !app.invitableRooms.isEmpty {
                CardButton(app.l10n.t("Inviter dans un salon", "Invite to room"), "person.badge.plus") { picking.toggle() }
                if picking {
                    VStack(spacing: 0) { ForEach(app.invitableRooms) { room($0) } }
                }
            }
            // Kept on this phone only, never sent.
            SheetField(label: app.l10n.t("Note privée", "Private note"), text: $note, max: FriendNote.max, lines: 4, focused: writing)
                .focused($writing)
                .onChange(of: note) { app.store.setFriendNote($0, for: friend.id) }
        }
        .onAppear {
            note = app.store.friendNote(friend.id)
            app.homeSocket.askMutuals(with: friend.id)
        }
    }

    private var invited: String { app.l10n.t("Invité", "Invited") }

    private func invite(_ room: Channel) {
        guard asked.insert(room.id).inserted else { return }
        app.invite(friend, to: room)
    }

    private func room(_ room: Channel) -> some View {
        let seated = app.members.filter { $0.voice?.channel == room.id }.count
        return Button { invite(room) } label: {
            HStack(spacing: 11) {
                Image(systemName: room.isVoice ? "speaker.wave.2" : "number").font(.icon(.callout, .medium)).foregroundColor(palette.textSecondary).frame(width: 28)
                Text(room.name).font(.ui(.subheadline, .semibold)).foregroundColor(palette.textPrimary).lineLimit(1)
                Spacer(minLength: 8)
                if asked.contains(room.id) {
                    Text(invited).font(.ui(.footnote)).foregroundColor(palette.textMuted)
                } else if seated > 0 {
                    Text(app.l10n.t("{0} en vocal", "{0} in voice").replacingOccurrences(of: "{0}", with: "\(seated)")).font(.ui(.footnote)).foregroundColor(palette.textMuted)
                }
            }
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

/// The friends and the servers in common. Nothing is said of what there is none of.
struct MutualsSections: View {
    let mutuals: Mutuals
    let leave: (@escaping () -> Void) -> Void
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette

    var body: some View {
        if !mutuals.friends.isEmpty {
            VStack(alignment: .leading, spacing: 2) {
                SheetHeading("\(app.l10n.t("Amis en commun", "Mutual friends")) · \(mutuals.friends.count)")
                ForEach(mutuals.friends) { one in
                    row(one.name) { RooftopAvatarView(name: one.name, avatarID: one.avatar, isHome: true, size: 32) } open: {
                        let there = ChatDestination.direct(targetID: one.id, title: one.name, isGroup: false)
                        app.selectedTab = .messages
                        app.pendingChatNavigation = there
                        app.openChat(there)
                    }
                }
            }
        }
        if !mutuals.servers.isEmpty {
            VStack(alignment: .leading, spacing: 2) {
                SheetHeading("\(app.l10n.t("Serveurs en commun", "Mutual servers")) · \(mutuals.servers.count)")
                ForEach(mutuals.servers) { one in
                    row(one.name) { ServerPicture(space: one.entry(frontURL: app.api.frontURL), size: 32).clipShape(Circle()) } open: {
                        if !app.goToServer(one.address), let url = URL(string: one.address) { UIApplication.shared.open(url) }
                    }
                }
            }
        }
    }

    private func row(_ name: String, @ViewBuilder _ picture: () -> some View, open: @escaping () -> Void) -> some View {
        let picture = picture()
        return Button { leave(open) } label: {
            HStack(spacing: 11) {
                picture.accessibilityHidden(true)
                Text(name).font(.ui(.subheadline, .semibold)).foregroundColor(palette.textPrimary).lineLimit(1)
                Spacer(minLength: 0)
            }
            .frame(minHeight: 48)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}
