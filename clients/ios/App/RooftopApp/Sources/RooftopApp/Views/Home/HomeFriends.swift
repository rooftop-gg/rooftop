import SwiftUI
import UIKit

/// One's friends in one row, as on the web (`presence-rail.ts`): in voice, online, « Invite », then offline.
struct HomeFriendsRail: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette
    let feed: HomeFeed
    let onOpen: (Person) -> Void

    /// Nobody is said absent before the server was heard.
    private var alone: Bool { app.homeConnected && feed.voice.isEmpty && feed.online.isEmpty }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HomeHeader(title: alone ? app.l10n.noOnlineFriends : app.l10n.onlineFriends, count: feed.voice.count + feed.online.count)
            ScrollView(.horizontal, showsIndicators: false) {
                LazyHStack(spacing: 12) {
                    ForEach(feed.voice) { pill($0) }
                    ForEach(feed.online) { tile($0, here: true) }
                    if app.account.name?.isEmpty == false { HomeInviteTile() }
                    ForEach(feed.offline) { tile($0, here: false) }
                }
                .padding(.horizontal, 16)
                .padding(.top, 5)
                // The row keeps its height when only pills are in sight.
                .frame(minHeight: 84)
            }
        }
    }

    /// A friend in voice: a tap joins their room.
    private func pill(_ friend: Person) -> some View {
        let room = friend.whereInfo?.room ?? ""
        return Button { app.joinFriend(friend) } label: {
            HStack(spacing: 10) {
                face(friend, size: 44, status: nil)
                VStack(alignment: .leading, spacing: 2) {
                    Text(friend.homeName).font(.ui(.subheadline, .semibold)).foregroundColor(palette.textPrimary).lineLimit(1)
                    HStack(spacing: 4) {
                        Image(systemName: "speaker.wave.2.fill").font(.icon(.caption2, .semibold))
                        Text(room).font(.ui(.caption)).lineLimit(1)
                    }
                    .foregroundColor(palette.success)
                }
                .frame(width: 110, alignment: .leading)
            }
            .padding(6)
            .padding(.trailing, 10)
            .background(palette.success.opacity(0.14), in: Capsule())
            .overlay(Capsule().stroke(palette.success.opacity(0.4), lineWidth: 1))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(app.l10n.t("Rejoindre {0} dans {1}", "Join {0} in {1}").filled(friend.homeName, room))
    }

    /// A friend who is not in voice: a tap opens the conversation.
    private func tile(_ friend: Person, here: Bool) -> some View {
        Button { onOpen(friend) } label: {
            HomeRailTile(label: friend.homeName) { face(friend, size: 52, status: here ? friend.effectiveStatus : nil) }
                .opacity(here ? 1 : 0.5)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(friend.homeName)
        .accessibilityValue(([here ? app.l10n.online : app.l10n.offline] + (friend.unread > 0 ? ["\(friend.unread)"] : [])).joined(separator: ", "))
    }

    private func face(_ friend: Person, size: CGFloat, status: String?) -> some View {
        RooftopAvatarView(name: friend.homeName, avatarID: friend.avatar, isHome: true, colorHex: friend.color, size: size, status: status)
            .overlay(alignment: .topTrailing) {
                if friend.unread > 0 {
                    Text(friend.unread > 99 ? "99+" : "\(friend.unread)")
                        .font(.ui(.caption2, .bold))
                        .foregroundColor(.white)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .background(palette.danger, in: Capsule())
                        .offset(x: 6, y: -4)
                }
            }
    }
}

/// Copies one's friend link, and says so for two seconds.
private struct HomeInviteTile: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette
    @State private var copies = 0
    @State private var copied = false

    var body: some View {
        Button {
            UIPasteboard.general.string = app.myFriendLink
            copied = true
            copies += 1
        } label: {
            HomeRailTile(label: copied ? app.l10n.t("Copié ✓", "Copied ✓") : app.l10n.t("Inviter", "Invite")) {
                Image(systemName: copied ? "checkmark" : "person.badge.plus")
                    .font(.icon(.title3, .medium))
                    .foregroundColor(copied ? palette.success : palette.accent)
                    .frame(width: 52, height: 52)
                    .background(palette.surfaceElevated, in: Circle())
                    .overlay(Circle().stroke(palette.border, lineWidth: 1))
            }
        }
        .buttonStyle(.plain)
        .accessibilityLabel(copied ? app.l10n.t("Copié ✓", "Copied ✓") : app.l10n.t("Copier mon lien d'ami", "Copy my friend link"))
        .task(id: copies) {
            guard copies > 0 else { return }
            try? await Task.sleep(nanoseconds: 2_000_000_000)
            if !Task.isCancelled { copied = false }
        }
    }
}

private struct HomeRailTile<Face: View>: View {
    @Environment(\.rooftopPalette) private var palette
    let label: String
    @ViewBuilder let face: Face

    var body: some View {
        VStack(spacing: 6) {
            face
            Text(label).font(.ui(.caption, .medium)).foregroundColor(palette.textPrimary).lineLimit(1)
        }
        .frame(width: 64)
        .contentShape(Rectangle())
    }
}

/// The name of a part of the home, with how many it holds.
struct HomeHeader: View {
    @Environment(\.rooftopPalette) private var palette
    let title: String
    let count: Int

    var body: some View {
        HStack(spacing: 6) {
            Text(title.uppercased())
                .font(.ui(.caption, .bold))
                .foregroundColor(palette.textMuted)
            if count > 0 {
                Text("\(count)")
                    .font(.ui(.caption2, .bold))
                    .foregroundColor(palette.textSecondary)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 1)
                    .background(palette.surfaceElevated, in: Capsule())
            }
        }
        .padding(.horizontal, 16)
    }
}
