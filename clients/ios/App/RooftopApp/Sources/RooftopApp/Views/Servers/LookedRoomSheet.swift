import SwiftUI

/// A voice room a link or a notification leads to: who is in it, and « Join ». Nobody is heard before that tap.
struct LookedRoomSheet: View {
    let room: Channel
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette

    var body: some View {
        let seated = app.voiceMembers(in: room.id)
        SheetPage(title: room.name) {
            VStack(alignment: .leading, spacing: 10) {
                Text(about(seated.count)).font(.ui(.footnote)).foregroundColor(palette.textMuted)
                ForEach(seated) { one in
                    HStack(spacing: 11) {
                        RooftopAvatarView(name: one.name, avatarID: one.avatar, serverBase: app.activeServerURL, isHome: false, colorHex: one.color, size: 32)
                        Text(one.name).font(.ui(.subheadline, .semibold)).foregroundColor(palette.textPrimary).lineLimit(1)
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        } foot: {
            CardButton(app.l10n.join, "speaker.wave.2", .main) {
                app.roomToEnter = room
                app.lookedRoom = nil
            }
        }
    }

    private func about(_ seated: Int) -> String {
        let voice = app.l10n.t("{0} en vocal", "{0} in voice").replacingOccurrences(of: "{0}", with: "\(seated)")
        return [app.serverInfo.name, seated > 0 ? voice : ""].filter { !$0.isEmpty }.joined(separator: " · ")
    }
}

extension AppModel {
    /// The sheet would cover the call that rings and the rules, both drawn under it.
    var shownLookedRoom: Channel? {
        ServerCard.showsLookedRoom(ringing: incomingRing != nil, rules: openRules != nil) ? lookedRoom : nil
    }

    func look(at room: Channel) {
        selectedTab = .servers
        activeChat = nil
        pendingChatNavigation = nil
        push.activeConversationKey = nil
        lookedRoom = room
        push.clearNotifications(matchingKey: "room:\(room.id):")
        push.clearNotifications(matchingKey: "tag:\(room.id):")
    }

    /// Once the window is gone: the call has a page of its own to show. The same way in as from the home: it waits for the
    /// server, and says when it does not answer.
    func enterLookedRoom() {
        guard let room = roomToEnter else { return }
        roomToEnter = nil
        // A server that is not in our list has no address of its own to come back to.
        guard spaceBaseURL(for: selectedSpaceSlug) == activeServerURL else { return joinVoiceChannel(room) }
        joinVoice(slug: selectedSpaceSlug, serverName: serverInfo.name, channelID: room.id, label: room.name)
    }
}
