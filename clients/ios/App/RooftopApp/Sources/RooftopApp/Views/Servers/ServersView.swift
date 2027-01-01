import SwiftUI
import UIKit

/// Native 2-pane mobile Servers screen (matching Desktop & Android muscle memory):
/// - Left 68pt vertical Server Rail (Hub + spaces + a server to add)
/// - Right full-bleed Channel Panel with categories, text & voice channels, live voice participants, and `+` create channel.
public struct ServersView: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette

    @State private var activeChat: ChatDestination?
    @State private var showDiscover = false
    @State private var showAddServer = false
    #if DEBUG
    @State private var debugRouteTaken = false
    #endif
    @State private var newRoom: RoomWindow?
    @State private var showSettings = false
    /// The room whose settings are open.
    @State private var settingsOf: String?
    @State private var folderSettings: OpenFolderSettings?
    @State private var leaving: PlaceDeparture.Ask?

    public init() {}

    /// Voice channels expose a paired shadow text channel via `textId`; hide those from the text list.
    private var voiceTextIDs: Set<String> {
        Set(app.channels.filter(\.isVoice).compactMap { $0.textId }.filter { !$0.isEmpty })
    }

    private var visibleChannels: [Channel] {
        let hidden = voiceTextIDs
        return app.channels
            .filter { $0.isVoice || !hidden.contains($0.id) }
            .sorted { ($0.position, $0.name.lowercased()) < ($1.position, $1.name.lowercased()) }
    }

    private var textChannels: [Channel] {
        visibleChannels.filter(\.isText)
    }

    private var voiceChannels: [Channel] {
        visibleChannels.filter(\.isVoice)
    }

    private var sortedCategories: [Category] {
        app.categories.sorted { ($0.position, $0.name.lowercased()) < ($1.position, $1.name.lowercased()) }
    }

    private var hasCategorizedChannels: Bool {
        let catIDs = Set(app.categories.map(\.id))
        // Who makes the rooms sees a category as soon as it is made, before it holds one.
        if !catIDs.isEmpty, app.serverRights.categories { return true }
        return !catIDs.isEmpty && visibleChannels.contains { ch in
            if let cid = ch.categoryId { return catIDs.contains(cid) }
            return false
        }
    }

    public var body: some View {
        NavigationStack {
            HStack(spacing: 0) {
                leftServerRail
                Rectangle()
                    .fill(palette.border)
                    .frame(width: 1)
                if app.selectedSpaceSlug.isEmpty { noServerPanel } else { rightChannelPanel }
            }
            .screenGround()
            .toolbar(.hidden, for: .navigationBar)
            // Read by the way back of the pages alone.
            .navigationTitle(showAddServer || showDiscover ? app.l10n.tabServers : showSettings || settingsOf != nil ? app.serverInfo.name : "")
            .navigationDestination(isPresented: $showDiscover) {
                DiscoverServersView(onOpenAddServer: {
                    showDiscover = false
                    showAddServer = true
                })
                .toolbar(.visible, for: .navigationBar)
            }
            .navigationDestination(isPresented: $showAddServer) {
                AddServerView(onOpenDiscover: {
                    showAddServer = false
                    showDiscover = true
                })
                .toolbar(.visible, for: .navigationBar)
            }
            .navigationDestination(isPresented: $showSettings) {
                ServerSettingsView().toolbar(.visible, for: .navigationBar)
            }
            .navigationDestination(isPresented: Binding(get: { settingsOf != nil }, set: { if !$0 { settingsOf = nil } })) {
                if let settingsOf { RoomSettingsView(roomID: settingsOf).toolbar(.visible, for: .navigationBar) }
            }
            .navigationDestination(isPresented: Binding(
                get: { activeChat != nil },
                set: { if !$0 { activeChat = nil } }
            )) {
                if let dest = activeChat {
                    ChatView(destination: dest)
                        .id(dest.id)
                        .toolbar(.visible, for: .navigationBar)
                }
            }
            .sheet(item: Binding(get: { app.shownLookedRoom }, set: { app.lookedRoom = $0 }), onDismiss: { app.enterLookedRoom() }) { LookedRoomSheet(room: $0) }
            .onChange(of: app.lookedRoom?.id) { if $0 != nil { activeChat = nil } }
            .onChange(of: app.leftServerURL) { left in if activeChat?.isOn(left) == true { activeChat = nil } }
            .sheet(item: $newRoom) { NewRoomSheet(window: $0) }
            .sheet(item: $folderSettings) { open in
                FolderSettingsSheet(folder: open.folder)
            }
            .onChange(of: app.spaceLayout) { layout in
                folderSettings = folderSettings?.after(folders: layout.folders, changed: layout.changed)
            }
            .onChange(of: app.pendingSelfHost?.base) { _ in showPendingSignIn() }
            .onChange(of: showAddServer) { shown in
                // Left without signing in. Once signed in, nothing waits any more.
                if !shown, app.pendingSelfHost != nil { app.cancelSelfHost() }
            }
            .onAppear {
                consumePendingChannelNavigation()
                showPendingSignIn()
            }
            #if DEBUG
            .task {
                guard !debugRouteTaken else { return }
                debugRouteTaken = true
                let route = ProcessInfo.processInfo.environment["ROOFTOP_DEBUG_ROUTE"]
                if route == "add-server" { showAddServer = true }
                if route == "discover" { showDiscover = true }
                // "room-new", "room-new:category": once the server says one may.
                if route?.hasPrefix("room-new") == true {
                    while !app.serverRights.categories { try? await Task.sleep(nanoseconds: 100_000_000) }
                    newRoom = RoomWindow(kind: route?.hasSuffix("category") == true ? .category : .text)
                }
            }
            #endif
            .onChange(of: app.pendingChatNavigation) { _ in consumePendingChannelNavigation() }
            #if DEBUG
            .onChange(of: app.channels) { newChannels in
                if activeChat == nil,
                   ProcessInfo.processInfo.environment["ROOFTOP_DEBUG_OPEN_CHAT"] == "1",
                   let first = newChannels.first(where: \.isText) {
                    activeChat = .channel(serverURL: app.activeServerURL, channelID: first.id, title: "#\(first.name)")
                }
            }
            #endif
        }
        .asksBeforeLeaving($leaving)
    }

    /// The page that signs in to a self-hosted server takes the place of what was open of it.
    private func showPendingSignIn() {
        guard app.pendingSelfHost != nil, !showAddServer, !showDiscover else { return }
        activeChat = nil
        showSettings = false
        settingsOf = nil
        showAddServer = true
    }

    private func consumePendingChannelNavigation() {
        if case .channel = app.pendingChatNavigation, let dest = app.pendingChatNavigation {
            activeChat = dest
            app.pendingChatNavigation = nil
        }
    }

    // MARK: - Left Vertical Server Rail

    private var leftServerRail: some View {
        ScrollView(.vertical, showsIndicators: false) {
            LazyVStack(spacing: 10) {
                if !app.onOwnServersOnly {
                    Button {
                        UIImpactFeedbackGenerator(style: .light).impactOccurred()
                        showDiscover = true
                    } label: {
                        Image(systemName: "globe")
                            .font(.icon(size: 19, weight: .semibold))
                            .foregroundColor(palette.accent)
                            .frame(width: 44, height: 44)
                            .background(palette.surfaceElevated, in: Circle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("\(app.l10n.t("Découvrir les serveurs", "Discover servers")) (/list)")

                    Rectangle()
                        .fill(palette.border)
                        .frame(width: 32, height: 1)
                        .padding(.vertical, 2)
                }

                ServerRailItems(settingsOf: $folderSettings, leaving: $leaving)

                Rectangle()
                    .fill(palette.border)
                    .frame(width: 32, height: 1)
                    .padding(.vertical, 2)

                Button {
                    UIImpactFeedbackGenerator(style: .light).impactOccurred()
                    showAddServer = true
                } label: {
                    Image(systemName: "plus")
                        .font(.icon(size: 19, weight: .semibold))
                        .foregroundColor(palette.success)
                        .frame(width: 44, height: 44)
                        .background(palette.surfaceElevated, in: Circle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(app.l10n.t("Ajouter un serveur", "Add a server"))
            }
            .padding(.vertical, 12)
            .padding(.bottom, app.voice.session != nil ? 72 : 12)
        }
        .scrollBounceBasedOnSize()
        .frame(width: 68)
        .background(palette.surface)
    }

    // MARK: - Right Channel Panel

    /// One is in no server at all.
    private var noServerPanel: some View {
        Button {
            showAddServer = true
        } label: {
            Label(app.l10n.t("Ajouter un serveur", "Add a server"), systemImage: "plus")
                .font(.ui(.headline, .semibold))
                .foregroundColor(palette.accent)
        }
        .buttonStyle(.plain)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private var rightChannelPanel: some View {
        VStack(spacing: 0) {
            if let bannerID = app.serverInfo.banner, !bannerID.isEmpty,
               let bannerURL = RooftopConfig.fileURL(fileID: bannerID, serverBase: app.activeServerURL, isHome: false) {
                CachedAsyncImage(url: bannerURL) { image in
                    image.resizable().scaledToFill()
                } placeholder: {
                    Rectangle().fill(palette.surfaceElevated)
                }
                .frame(maxWidth: .infinity)
                .frame(height: 82)
                .clipped()
            }

            // Space header
            HStack(spacing: 10) {
                ServerLogoTile(size: 24)
                VStack(alignment: .leading, spacing: 2) {
                    Text(app.serverInfo.name.isEmpty ? (app.selectedSpaceSlug.isEmpty ? "Rooftop" : app.selectedSpaceSlug) : app.serverInfo.name)
                        .font(.ui(.headline, .bold))
                        .foregroundColor(palette.textPrimary)
                        .lineLimit(1)
                    // Its numbers are on its card.
                    if !app.serverConnected && app.serverNeedsSignIn == nil && (app.serverLate || visibleChannels.isEmpty) {
                        Text(app.serverStatusText.isEmpty ? app.l10n.t("Connexion…", "Connecting…") : app.serverStatusText)
                            .font(.ui(.caption))
                            .foregroundColor(palette.warning)
                    }
                }
                Spacer()

                if app.serverRights.categories {
                    Button {
                        UIImpactFeedbackGenerator(style: .light).impactOccurred()
                        newRoom = RoomWindow()
                    } label: {
                        Image(systemName: "plus")
                            .font(.icon(size: 16, weight: .semibold))
                            .foregroundColor(palette.textSecondary)
                            .frame(width: 32, height: 32)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(app.l10n.t("Nouveau salon", "New room"))
                    .accessibilityIdentifier("room-new")
                }

                Menu {
                    if app.serverRights.any {
                        Button {
                            showSettings = true
                        } label: {
                            Label(app.l10n.t("Paramètres du serveur", "Server settings"), systemImage: "gearshape")
                        }
                    }
                    Button {
                        let link = app.shareableInviteURL(for: app.selectedSpaceSlug)
                        UIPasteboard.general.string = link
                        app.showToast(app.l10n.t("Lien d'invitation copié", "Invite link copied"))
                    } label: {
                        Label(app.l10n.t("Copier le lien d'invitation", "Copy invite link"), systemImage: "link")
                    }
                    Button {
                        app.markActiveSpaceAllRead()
                        app.showToast(app.l10n.markAllRead)
                    } label: {
                        Label(app.l10n.markAllRead, systemImage: "checkmark.circle")
                    }
                    if !app.onOwnServersOnly { FeedbackMenuItem() }
                    LeaveServerItem(slug: app.selectedSpaceSlug, asking: $leaving)
                } label: {
                    Image(systemName: "ellipsis")
                        .font(.icon(size: 16, weight: .semibold))
                        .foregroundColor(palette.textSecondary)
                        .frame(width: 32, height: 32)
                        .contentShape(Rectangle())
                }
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 12)

            Rectangle()
                .fill(palette.border)
                .frame(height: 1)

            if let words = app.serverNeedsSignIn {
                VStack(spacing: 14) {
                    Text(words)
                        .font(.ui(.subheadline))
                        .foregroundColor(palette.textSecondary)
                        .multilineTextAlignment(.center)
                    SettingsAct(label: app.l10n.t("Se connecter", "Sign in")) { app.askOwnSignIn(at: app.activeServerURL) }
                }
                .padding(.horizontal, 24)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if !app.serverConnected && visibleChannels.isEmpty {
                VStack(spacing: 10) {
                    Spacer()
                    ProgressView()
                        .tint(palette.accent)
                    Text(app.serverStatusText.isEmpty ? app.l10n.t("Connexion…", "Connecting…") : app.serverStatusText)
                        .font(.ui(.caption))
                        .foregroundColor(palette.textMuted)
                    Spacer()
                }
                .frame(maxWidth: .infinity)
            } else {
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 4) {
                        ServerCardBody()
                        if hasCategorizedChannels {
                            categorizedChannelList
                        } else {
                            flatChannelList
                        }
                    }
                    .padding(.horizontal, 10)
                    .padding(.vertical, 10)
                    .padding(.bottom, app.voice.session != nil ? 76 : 16)
                }
                .id(app.selectedSpaceSlug)
                .scrollBounceBasedOnSize()
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    @ViewBuilder
    private var categorizedChannelList: some View {
        let catIDs = Set(sortedCategories.map(\.id))
        let uncategorized = visibleChannels.filter { ch in
            guard let cid = ch.categoryId else { return true }
            return !catIDs.contains(cid)
        }
        if !uncategorized.isEmpty {
            ForEach(uncategorized) { ch in
                channelRow(ch)
            }
        }
        ForEach(sortedCategories) { cat in
            let items = visibleChannels.filter { $0.categoryId == cat.id }
            if !items.isEmpty || app.serverRights.categories {
                channelSectionHeader(cat.name)
                ForEach(items) { ch in
                    channelRow(ch)
                }
            }
        }
    }

    @ViewBuilder
    private var flatChannelList: some View {
        if !textChannels.isEmpty {
            channelSectionHeader(app.l10n.textChannels)
            ForEach(textChannels) { ch in
                textChannelRow(ch)
            }
        }
        if !voiceChannels.isEmpty {
            channelSectionHeader(app.l10n.voiceChannels)
                .padding(.top, textChannels.isEmpty ? 0 : 10)
            ForEach(voiceChannels) { ch in
                voiceChannelRow(ch)
            }
        }
    }

    private func channelSectionHeader(_ title: String) -> some View {
        Text(title.uppercased())
            .font(.ui(.caption2, .bold))
            .tracking(0.7)
            .foregroundColor(palette.textMuted)
            .padding(.horizontal, 8)
            .padding(.top, 10)
            .padding(.bottom, 4)
    }

    @ViewBuilder
    private func channelRow(_ ch: Channel) -> some View {
        if ch.isVoice {
            voiceChannelRow(ch)
        } else {
            textChannelRow(ch)
        }
    }

    private func textChannelRow(_ ch: Channel) -> some View {
        let muted = app.isSpaceMuted(app.selectedSpaceSlug) || app.roomNotify(ch.id) == .muted
        let unread = muted ? 0 : (app.channelReads[ch.id]?.unread ?? 0)
        let tagged = muted ? 0 : (app.channelReads[ch.id]?.tagged ?? 0)
        return Button {
            let dest = ChatDestination.channel(serverURL: app.activeServerURL, channelID: ch.id, title: "#\(ch.name)")
            app.prehydrateChat(dest)
            activeChat = dest
        } label: {
            HStack(spacing: 10) {
                let chIcon: String = {
                    if ch.encrypted == true { return "lock.shield.fill" }
                    if ch.closed == true { return "lock.fill" }
                    if ch.readonly == true { return "megaphone.fill" }
                    return "number"
                }()
                let iconColor: Color = {
                    if ch.encrypted == true { return palette.success }
                    return unread > 0 ? palette.textPrimary : palette.textMuted
                }()
                Image(systemName: chIcon)
                    .font(.icon(size: 13, weight: .medium))
                    .foregroundColor(iconColor)
                    .frame(width: 18)
                HStack(spacing: 5) {
                    RoomPicture(fileID: ch.image, serverBase: app.activeServerURL, size: RooftopGlyph.channelIcon)
                    Text(ch.name)
                        .font(.ui(.subheadline, unread > 0 ? .bold : .medium))
                        .foregroundColor(unread > 0 ? palette.textPrimary : palette.textSecondary)
                        .lineLimit(1)
                }
                Spacer()
                if tagged > 0 {
                    Text("@\(tagged)")
                        .font(.ui(.caption2, .bold))
                        .foregroundColor(.white)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .background(palette.danger, in: Capsule())
                } else if unread > 0 {
                    Circle()
                        .fill(palette.textPrimary)
                        .frame(width: 7, height: 7)
                }
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 9)
            .contentShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
        }
        .buttonStyle(.plain)
        .contextMenu {
            if !ch.isAway(app.serverInfo) {
                RoomNotifyMenu(roomID: ch.id)
            }
            Button { settingsOf = ch.id } label: {
                Label(app.l10n.t("Réglages du salon", "Room settings"), systemImage: "gearshape")
            }
        }
    }

    private func voiceChannelRow(_ ch: Channel) -> some View {
        let seated = app.voiceMembers(in: ch.id)
        let isHere = app.voice.session?.isHome == false && app.voice.session?.targetID == ch.id
        let isActive = isHere || !seated.isEmpty

        return VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 8) {
                Button {
                    if isHere {
                        app.showVoiceStage = true
                    } else {
                        UIImpactFeedbackGenerator(style: .light).impactOccurred()
                        app.joinVoiceChannel(ch)
                    }
                } label: {
                    HStack(spacing: 10) {
                        Image(systemName: isActive ? "speaker.wave.2.fill" : "speaker.wave.2")
                            .font(.icon(size: 14, weight: .semibold))
                            .foregroundColor(isActive ? palette.success : palette.textMuted)
                            .frame(width: 18)
                        HStack(spacing: 5) {
                            RoomPicture(fileID: ch.image, serverBase: app.activeServerURL, size: RooftopGlyph.channelIcon)
                            Text(ch.name)
                                .font(.ui(.subheadline, isHere ? .bold : .medium))
                                .foregroundColor(isHere ? palette.success : palette.textPrimary)
                                .lineLimit(1)
                        }
                        Spacer()
                        if !seated.isEmpty {
                            Text("\(seated.count)")
                                .font(.ui(.caption2, .bold))
                                .foregroundColor(palette.textMuted)
                        }
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)

                if let textID = ch.textId, !textID.isEmpty {
                    let muted = app.isSpaceMuted(app.selectedSpaceSlug) || app.roomNotify(ch.id) == .muted
                    let chatUnread = muted ? 0 : (app.channelReads[textID]?.unread ?? 0)
                    let chatTagged = muted ? 0 : (app.channelReads[textID]?.tagged ?? 0)
                    Button {
                        activeChat = .channel(serverURL: app.activeServerURL, channelID: textID, title: ch.name)
                    } label: {
                        HStack(spacing: 4) {
                            Text("Chat")
                                .font(.ui(.caption, .semibold))
                                .foregroundColor(chatUnread > 0 ? palette.textPrimary : palette.accent)
                            if chatTagged > 0 {
                                Text("@\(chatTagged)")
                                    .font(.ui(.caption2, .bold))
                                    .foregroundColor(.white)
                                    .padding(.horizontal, 5)
                                    .padding(.vertical, 1)
                                    .background(palette.danger, in: Capsule())
                            } else if chatUnread > 0 {
                                Circle()
                                    .fill(palette.textPrimary)
                                    .frame(width: 6, height: 6)
                            }
                        }
                        .padding(.horizontal, 8)
                        .padding(.vertical, 4)
                        .background(chatUnread > 0 ? palette.accent : palette.accentSoft, in: Capsule())
                    }
                    .buttonStyle(.plain)
                }
            }

            if !seated.isEmpty {
                VStack(alignment: .leading, spacing: 5) {
                    ForEach(seated) { member in
                        HStack(spacing: 8) {
                            RooftopAvatarView(
                                name: member.name,
                                avatarID: member.avatar,
                                serverBase: app.activeServerURL,
                                isHome: false,
                                colorHex: member.color,
                                size: 24
                            )
                            Text(member.name)
                                .font(.ui(.footnote))
                                .foregroundColor(palette.textSecondary)
                                .lineLimit(1)
                            Spacer()
                            if member.voice?.muted == true {
                                Image(systemName: "mic.slash.fill")
                                    .font(.icon(.caption2))
                                    .foregroundColor(palette.dangerText)
                            }
                            if member.voice?.deafened == true {
                                Image(systemName: "headphones.slash")
                                    .font(.icon(.caption2))
                                    .foregroundColor(palette.dangerText)
                            }
                            if member.voice?.screen == true {
                                Text("LIVE")
                                    .font(.ui(size: 9, weight: .black))
                                    .foregroundColor(.white)
                                    .padding(.horizontal, 5)
                                    .padding(.vertical, 1.5)
                                    .background(palette.danger, in: RoundedRectangle(cornerRadius: 4, style: .continuous))
                            }
                        }
                        .padding(.leading, 26)
                    }
                }
                .padding(.top, 2)
            }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 10)
        .background(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .fill(isActive ? palette.surface : Color.clear)
        )
        .contextMenu {
            if !ch.isAway(app.serverInfo) {
                RoomNotifyMenu(roomID: ch.id)
            }
            Button { settingsOf = ch.id } label: {
                Label(app.l10n.t("Réglages du salon", "Room settings"), systemImage: "gearshape")
            }
        }
    }
}

private extension View {
    /// Lock vertical scroll bounce when the list fits cleanly inside the viewport (iOS 16.4+).
    @ViewBuilder
    func scrollBounceBasedOnSize() -> some View {
        if #available(iOS 16.4, *) {
            self.scrollBounceBehavior(.basedOnSize)
        } else {
            self
        }
    }
}
