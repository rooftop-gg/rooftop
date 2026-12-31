import SwiftUI

public struct HomeView: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette
    private struct HomeMediaPreview: Identifiable {
        let id = UUID()
        let album: ViewerAlbum
        let serverBase: String
    }

    @State private var activeChat: ChatDestination?
    @State private var viewingMedia: HomeMediaPreview?
    @State private var serverFilter: String? = nil
    @State private var unreadOnly: Bool = false
    @State private var addsServer = false
    @State private var namesRoom = false
    /// Enters the room just made, once the window that made it is gone.
    @State private var enterMade: (() -> Void)?
    /// The page is drawn again each time a voice is heard: what it shows is only worked out when it changes.
    @State private var kept = HomeKept()
    /// How many times friends changed rooms.
    @State private var moves = 0
    @State private var showServerFilterSheet: Bool = false

    public init() {}

    public var body: some View {
        let shown = kept.read(app.homeSources, make: { app.homeShown($0) })
        let hero = shown.hero
        let feed = shown.feed
        let servers = HomeFeed.serverFilters(servers: app.catchup.servers, items: app.catchup.items)
        let activeSlug = (serverFilter != nil && servers.contains(where: { $0.slug == serverFilter })) ? serverFilter : nil
        let hiddenServers = app.homeCatchupHiddenServers
        let activeHiddenCount = HomeFeed.activeHiddenCount(servers: servers, hiddenServers: hiddenServers)
        let visibleRooms = feed.filteredRooms(serverSlug: activeSlug, unreadOnly: unreadOnly, hiddenServers: hiddenServers)
        let showChats = activeSlug == nil
        let hasAnyVisible = (showChats && !feed.chats.isEmpty) || !visibleRooms.isEmpty
        let live = feed.live.filter { $0.serverSlug != hero?.slug || $0.channelId != hero?.id }

        NavigationStack {
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 20) {
                    HomeFriendsRail(feed: feed) {
                        let dest = ChatDestination.direct(targetID: $0.id, title: $0.homeName, isGroup: false)
                        app.prehydrateChat(dest)
                        activeChat = dest
                    }

                    HomeHero(room: hero, free: feed.online, onOpen: { read($0.slug, $0.textID, $0.name) }, onAddServer: { addsServer = true }, onName: { namesRoom = true })

                    // Live Voice Rooms Right Now (1-tap join)
                    if !live.isEmpty {
                        VStack(alignment: .leading, spacing: 10) {
                            HomeHeader(title: app.l10n.liveNow, count: live.count)
                            ForEach(live) { item in
                                HStack(spacing: 12) {
                                    Image(systemName: "waveform")
                                        .font(.icon(size: 16, weight: .semibold))
                                        .foregroundColor(palette.success)
                                        .frame(width: 38, height: 38)
                                        .background(palette.success.opacity(0.16), in: RoundedRectangle(cornerRadius: 10, style: .continuous))

                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(item.channelName)
                                            .font(.ui(.subheadline, .semibold))
                                            .foregroundColor(palette.textPrimary)
                                        Text("\(item.serverName) · \(item.liveMembers.map(\.name).joined(separator: ", "))")
                                            .font(.ui(.caption))
                                            .foregroundColor(palette.textSecondary)
                                            .lineLimit(1)
                                    }

                                    Spacer()

                                    let itemBase = app.spaceBaseURL(for: item.serverSlug)
                                    let inThisVoice = app.voice.session.map {
                                        !$0.isHome
                                            && LocalCacheStore.normalizeServerURL($0.serverURL) == LocalCacheStore.normalizeServerURL(itemBase)
                                            && $0.targetID == item.channelId
                                    } ?? false
                                    HomeJoinButton(label: inThisVoice ? app.l10n.returnToCall : app.l10n.join) {
                                        UIImpactFeedbackGenerator(style: .light).impactOccurred()
                                        if inThisVoice {
                                            app.showVoiceStage = true
                                        } else {
                                            app.api.countUse("ux_feed_action", detail: "join_voice")
                                            app.joinLiveVoiceFromCatchup(item: item)
                                        }
                                    }
                                }
                                .padding(12)
                                .background(palette.surface, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                                .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).stroke(palette.border, lineWidth: 1))
                                .padding(.horizontal, 16)
                            }
                        }
                    }

                    // Unread Channels & Mentions Catch-up (Desktop parity: server filter, unread toggle, icons, media preview)
                    VStack(alignment: .leading, spacing: 10) {
                        HStack(spacing: 6) {
                            Text(app.l10n.catchUp.uppercased())
                                .font(.ui(.caption, .bold))
                                .foregroundColor(palette.textMuted)
                            let headerMissed = feed.missedCount(serverSlug: activeSlug, hiddenServers: hiddenServers)
                            if headerMissed > 0 {
                                Text("\(headerMissed)")
                                    .font(.ui(.caption2, .bold))
                                    .foregroundColor(palette.textSecondary)
                                    .padding(.horizontal, 6)
                                    .padding(.vertical, 1)
                                    .background(palette.surfaceElevated, in: Capsule())
                            }
                            Spacer()
                            if servers.count >= 2 || activeHiddenCount > 0 {
                                Button {
                                    showServerFilterSheet = true
                                } label: {
                                    HStack(spacing: 4) {
                                        Image(systemName: activeHiddenCount > 0 ? "eye.slash" : "line.3.horizontal.decrease")
                                            .font(.system(size: 11, weight: .semibold))
                                        Text(activeHiddenCount > 0 ? app.l10n.hiddenServersBadge(activeHiddenCount) : app.l10n.filterServers)
                                            .font(.ui(.caption, activeHiddenCount > 0 ? .bold : .medium))
                                    }
                                    .foregroundColor(activeHiddenCount > 0 ? palette.textPrimary : palette.textMuted)
                                    .padding(.horizontal, 10)
                                    .padding(.vertical, 5)
                                    .background(activeHiddenCount > 0 ? palette.accent.opacity(0.22) : palette.surface, in: Capsule())
                                    .overlay(Capsule().stroke(activeHiddenCount > 0 ? palette.accent.opacity(0.65) : palette.border, lineWidth: 1))
                                }
                                .buttonStyle(.plain)
                            }
                            if !feed.rooms.isEmpty || unreadOnly {
                                Button {
                                    unreadOnly.toggle()
                                } label: {
                                    Text(app.l10n.filterUnread)
                                        .font(.ui(.caption, unreadOnly ? .bold : .medium))
                                        .foregroundColor(unreadOnly ? palette.textPrimary : palette.textMuted)
                                        .padding(.horizontal, 10)
                                        .padding(.vertical, 5)
                                        .background(unreadOnly ? palette.accent.opacity(0.22) : palette.surface, in: Capsule())
                                        .overlay(Capsule().stroke(unreadOnly ? palette.accent.opacity(0.65) : palette.border, lineWidth: 1))
                                }
                                .buttonStyle(.plain)
                            }
                        }
                        .padding(.horizontal, 16)

                        if servers.count >= 2 {
                            ScrollView(.horizontal, showsIndicators: false) {
                                HStack(spacing: 8) {
                                    serverFilterChip(
                                        title: app.l10n.filterAll,
                                        selected: activeSlug == nil,
                                        iconURL: nil,
                                        isHub: false,
                                        dotColor: nil
                                    ) {
                                        serverFilter = nil
                                        Task { await app.refreshCatchup(serverSlug: nil) }
                                    }
                                    ForEach(servers) { srv in
                                        let base = app.spaceBaseURL(for: srv.slug)
                                        let url = srv.icon.flatMap { RooftopConfig.fileURL(fileID: $0, serverBase: base, isHome: false) }
                                        let dot: Color? = srv.mentions > 0 ? palette.danger : (srv.unread > 0 ? palette.accent : (srv.liveCount > 0 ? palette.success : nil))
                                        let isHidden = hiddenServers.contains(srv.slug.lowercased())
                                        serverFilterChip(
                                            title: srv.name,
                                            selected: activeSlug == srv.slug,
                                            iconURL: url,
                                            isHub: srv.slug == "hub",
                                            dotColor: dot,
                                            excludedFromAll: isHidden && activeSlug != srv.slug
                                        ) {
                                            let nextSlug = (activeSlug == srv.slug) ? nil : srv.slug
                                            serverFilter = nextSlug
                                            Task { await app.refreshCatchup(serverSlug: nextSlug) }
                                        }
                                        .contextMenu {
                                            Button {
                                                app.toggleHomeCatchupServerHidden(srv.slug)
                                            } label: {
                                                Label(
                                                    isHidden ? app.l10n.showInAll : app.l10n.hideFromAll,
                                                    systemImage: isHidden ? "eye" : "eye.slash"
                                                )
                                            }
                                        }
                                    }
                                }
                                .padding(.horizontal, 16)
                            }
                        }

                        if !hasAnyVisible {
                            if app.catchupError && feed.rooms.isEmpty {
                                actionHint(app.l10n.catchupLoadFailed, button: app.l10n.retrySend) {
                                    Task { await app.refreshCatchup() }
                                }
                            } else if unreadOnly || activeSlug != nil {
                                actionHint(
                                    unreadOnly ? app.l10n.allCaughtUp : app.l10n.noServerActivity,
                                    button: app.l10n.showAll
                                ) {
                                    unreadOnly = false
                                    serverFilter = nil
                                }
                            } else if activeHiddenCount > 0 {
                                actionHint(
                                    app.l10n.someServersHiddenFromAll,
                                    button: app.l10n.showAllServers
                                ) {
                                    app.resetHomeCatchupHiddenServers()
                                }
                            } else if !app.isLoadingCatchup, app.homeConnected {
                                hint(app.l10n.allCaughtUp)
                            }
                        } else {
                            if showChats {
                                ForEach(feed.chats) { chat in
                                    Button {
                                        let dest = ChatDestination.direct(targetID: chat.id, title: chat.title, isGroup: chat.isGroup)
                                        app.prehydrateChat(dest)
                                        activeChat = dest
                                    } label: {
                                        row(at: chat.lastAt, badge: "\(chat.unread)", badgeColor: palette.danger) {
                                            RooftopAvatarView(name: chat.title, avatarID: chat.avatar, isHome: true, colorHex: chat.color, size: 36)
                                            Text(chat.title)
                                                .font(.ui(.subheadline, .semibold))
                                                .foregroundColor(palette.textPrimary)
                                                .lineLimit(1)
                                        }
                                    }
                                    .buttonStyle(.plain)
                                }
                            }
                            ForEach(visibleRooms) { item in
                                catchupRoomRow(item, showServerBadge: activeSlug == nil)
                            }
                        }
                    }

                    // Bottom spacer so voice pill never overlaps content
                    Spacer(minLength: 90)
                }
                .padding(.top, 12)
            }
            .screenGround()
            .navigationTitle(app.l10n.tabHome)
            .toolbar {
                ToolbarItem(placement: .navigationBarTrailing) {
                    FeedbackMenu()
                }
            }
            // Come back to, it says what was missed meanwhile.
            .onChange(of: app.selectedTab) { tab in
                if tab == .home { Task { await app.refreshCatchup() } }
            }
            // Friends moved between rooms: what the home says of the servers follows. Several move together: they are asked once.
            .onChange(of: app.friends.compactMap { $0.whereInfo?.roomId }.sorted()) { _ in moves += 1 }
            .task(id: moves) {
                guard moves > 0, (try? await Task.sleep(nanoseconds: 1_000_000_000)) != nil else { return }
                await app.refreshCatchup()
                if let activeSlug { await app.refreshCatchup(serverSlug: activeSlug) }
            }
            .refreshable {
                await app.refreshCatchup(serverSlug: activeSlug)
            }
            .fullScreenCover(item: $viewingMedia) { preview in
                MediaViewer(album: preview.album, app: app, serverBase: preview.serverBase, isHome: false)
            }
            .sheet(isPresented: $namesRoom, onDismiss: {
                enterMade?()
                enterMade = nil
            }) {
                NewRoomSheet(window: RoomWindow(kind: .voice), make: { draft in
                    let made = await app.makeRoom(draft)
                    enterMade = made.enter
                    return made.why
                })
            }
            .navigationDestination(isPresented: $addsServer) { AddServerView() }
            .sheet(isPresented: $showServerFilterSheet) {
                serverFilterSheet(servers: servers, hiddenServers: hiddenServers, activeHiddenCount: activeHiddenCount)
                    .presentationDetents([.medium, .large])
            }
            .onChange(of: app.leftServerURL) { left in if activeChat?.isOn(left) == true { activeChat = nil } }
            .navigationDestination(isPresented: Binding(
                get: { activeChat != nil },
                set: { if !$0 { activeChat = nil } }
            )) {
                if let dest = activeChat {
                    ChatView(destination: dest)
                        .id(dest.id)
                }
            }
        }
    }

    private func read(_ slug: String, _ room: String, _ name: String) {
        app.selectSpace(slug: slug)
        let dest = ChatDestination.channel(serverURL: app.spaceBaseURL(for: slug), channelID: room, title: "#\(name)")
        app.prehydrateChat(dest)
        activeChat = dest
    }

    @ViewBuilder
    private func catchupRoomRow(_ item: CatchupChannelItem, showServerBadge: Bool) -> some View {
        let base = app.spaceBaseURL(for: item.serverSlug)
        let serverIconURL = item.serverIcon.flatMap { RooftopConfig.fileURL(fileID: $0, serverBase: base, isHome: false) }
        let mediaURL = item.picture(base: base)
        let isUnread = item.unread > 0 || item.mentions > 0
        let mediaLabel = app.l10n.catchupMediaLabel(item.lastMediaKind)

        Button {
            app.api.countUse("ux_feed_action", detail: "open_room")
            read(item.serverSlug, item.textChannelId, item.channelName)
        } label: {
            row(
                at: item.lastAt,
                badge: item.mentions > 0 ? "@\(item.mentions)" : item.unread > 0 ? "\(item.unread)" : nil,
                badgeColor: item.mentions > 0 ? palette.danger : palette.accent,
                alignTop: mediaURL != nil
            ) {
                serverBadgeIcon(name: item.serverName, slug: item.serverSlug, iconURL: serverIconURL, live: item.liveCount > 0)
                VStack(alignment: .leading, spacing: 4) {
                    HStack(spacing: 5) {
                        Image(systemName: item.channelKind == "voice" ? "speaker.wave.2.fill" : "number")
                            .font(.icon(size: 12, weight: .semibold))
                            .foregroundColor(item.liveCount > 0 ? palette.success : (isUnread ? palette.accent : palette.textMuted))
                        Text(item.channelName)
                            .font(.ui(.subheadline, isUnread ? .bold : .semibold))
                            .foregroundColor(isUnread ? palette.textPrimary : palette.textSecondary)
                            .lineLimit(1)
                        if showServerBadge && !item.serverName.isEmpty {
                            Text(item.serverName)
                                .font(.ui(.caption2, .medium))
                                .foregroundColor(palette.textMuted)
                                .lineLimit(1)
                                .padding(.horizontal, 6)
                                .padding(.vertical, 2)
                                .background(palette.surfaceElevated, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                        }
                    }

                    if let author = item.lastAuthor, !author.isEmpty {
                        HStack(alignment: .top, spacing: 6) {
                            if item.lastAuthorIsWebhook {
                                webhookMiniAvatar(url: item.hookFace(base: base), colorHex: item.lastAuthorColor)
                            } else {
                                RooftopAvatarView(name: author, avatarID: item.lastAuthorAvatar, serverBase: base, isHome: false, size: 16)
                            }
                            let extraAuthors = (item.unreadAuthors ?? 0) > 1 ? " · \(app.l10n.moreAuthors((item.unreadAuthors ?? 1) - 1))" : ""
                            let bodyText: String = {
                                if let snippet = item.lastSnippet, !snippet.isEmpty {
                                    if let mediaLabel {
                                        return "\(author): [\(mediaLabel)] \(snippet)\(extraAuthors)"
                                    }
                                    return "\(author): \(snippet)\(extraAuthors)"
                                }
                                if let mediaLabel {
                                    return "\(author) · \(mediaLabel)\(extraAuthors)"
                                }
                                return "\(author)\(extraAuthors)"
                            }()
                            Text(bodyText)
                                .font(.ui(.caption))
                                .foregroundColor(palette.textSecondary)
                                .multilineTextAlignment(.leading)
                                .lineLimit(2)
                        }
                    } else if let snippet = item.lastSnippet, !snippet.isEmpty {
                        let extraAuthors = (item.unreadAuthors ?? 0) > 1 ? " · \(app.l10n.moreAuthors((item.unreadAuthors ?? 1) - 1))" : ""
                        let prefix = mediaLabel.map { "[\($0)] " } ?? ""
                        Text("\(prefix)\(snippet)\(extraAuthors)")
                            .font(.ui(.caption))
                            .foregroundColor(palette.textSecondary)
                            .multilineTextAlignment(.leading)
                            .lineLimit(2)
                    } else if let mediaLabel {
                        Text(mediaLabel)
                            .font(.ui(.caption))
                            .foregroundColor(palette.textSecondary)
                            .lineLimit(1)
                    }

                    if let mediaURL {
                        ZStack(alignment: .bottomTrailing) {
                            CachedAsyncImage(url: mediaURL, maxPixelSize: 420, shared: true) { img in
                                img.resizable().scaledToFill()
                            } placeholder: {
                                RoundedRectangle(cornerRadius: 10, style: .continuous)
                                    .fill(palette.surfaceElevated)
                                    .overlay(Image(systemName: "photo").foregroundColor(palette.textMuted))
                            }
                            .frame(width: 196, height: 110)
                            .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                            .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(palette.border, lineWidth: 1))

                            if let count = item.lastMediaCount, count > 1 {
                                Text("+\(count - 1)")
                                    .font(.ui(.caption2, .bold))
                                    .foregroundColor(.white)
                                    .padding(.horizontal, 6)
                                    .padding(.vertical, 2)
                                    .background(Color.black.opacity(0.75), in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                                    .padding(6)
                            }
                        }
                        .padding(.top, 2)
                        .onTapGesture {
                            let rawID = item.lastMediaUrl ?? mediaURL.absoluteString
                            let mime = item.lastMediaKind == "video" ? "video/mp4" : "image/jpeg"
                            let file = ViewerFile(FileRef(id: rawID, type: mime, name: nil), url: mediaURL)
                            viewingMedia = HomeMediaPreview(album: ViewerAlbum(files: [file], start: 0), serverBase: base)
                        }
                    }
                }
            }
        }
        .buttonStyle(.plain)
    }

    @ViewBuilder
    private func serverBadgeIcon(name: String, slug: String, iconURL: URL?, live: Bool) -> some View {
        ZStack(alignment: .bottomTrailing) {
            Group {
                if let iconURL {
                    CachedAsyncImage(url: iconURL, maxPixelSize: 96) { img in
                        img.resizable().scaledToFill()
                    } placeholder: {
                        serverInitialTile(name)
                    }
                } else if slug == "hub" {
                    RooftopLogoMark(size: 36)
                } else {
                    serverInitialTile(name)
                }
            }
            .frame(width: 36, height: 36)
            .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))

            if live {
                Circle()
                    .fill(palette.success)
                    .frame(width: 10, height: 10)
                    .overlay(Circle().stroke(palette.surface, lineWidth: 2))
                    .offset(x: 2, y: 2)
            }
        }
    }

    private func serverInitialTile(_ name: String) -> some View {
        let letters = String(name.trimmingCharacters(in: .whitespacesAndNewlines).prefix(2)).uppercased()
        return ZStack {
            RoundedRectangle(cornerRadius: 10, style: .continuous).fill(palette.surfaceElevated)
            Text(letters.isEmpty ? "R" : letters)
                .font(.ui(size: 13, weight: .bold))
                .foregroundColor(palette.textPrimary)
        }
    }

    @ViewBuilder
    private func webhookMiniAvatar(url: URL?, colorHex: String?) -> some View {
        let tint = colorHex.flatMap { Color(hexString: $0) } ?? palette.accent
        Group {
            if let url {
                CachedAsyncImage(url: url, maxPixelSize: 48) { img in
                    img.resizable().scaledToFill()
                } placeholder: {
                    ZStack {
                        Circle().fill(tint.opacity(0.22))
                        Image(systemName: "bolt.fill").font(.system(size: 8, weight: .bold)).foregroundColor(tint)
                    }
                }
            } else {
                ZStack {
                    Circle().fill(tint.opacity(0.22))
                    Image(systemName: "bolt.fill").font(.system(size: 8, weight: .bold)).foregroundColor(tint)
                }
            }
        }
        .frame(width: 16, height: 16)
        .clipShape(Circle())
    }

    private func serverFilterSheet(
        servers: [CatchupServerSummary],
        hiddenServers: Set<String>,
        activeHiddenCount: Int
    ) -> some View {
        NavigationStack {
            List {
                ForEach(servers) { srv in
                    let isVisible = !hiddenServers.contains(srv.slug.lowercased())
                    let base = app.spaceBaseURL(for: srv.slug)
                    let url = srv.icon.flatMap { RooftopConfig.fileURL(fileID: $0, serverBase: base, isHome: false) }
                    Toggle(isOn: Binding(
                        get: { isVisible },
                        set: { _ in app.toggleHomeCatchupServerHidden(srv.slug) }
                    )) {
                        HStack(spacing: 10) {
                            if let url {
                                CachedAsyncImage(url: url, maxPixelSize: 64) { img in
                                    img.resizable().scaledToFill()
                                } placeholder: {
                                    Circle().fill(palette.surfaceElevated)
                                }
                                .frame(width: 24, height: 24)
                                .clipShape(Circle())
                            } else if srv.slug == "hub" {
                                RooftopLogoMark(size: 24)
                                    .clipShape(Circle())
                            } else {
                                serverInitialTile(srv.name)
                                    .frame(width: 24, height: 24)
                                    .clipShape(Circle())
                            }
                            Text(srv.name.isEmpty ? srv.slug : srv.name)
                                .font(.ui(.body, .medium))
                                .foregroundColor(palette.textPrimary)
                        }
                    }
                    .tint(palette.accent)
                    .listRowBackground(palette.surface)
                }
                if activeHiddenCount > 0 {
                    Section {
                        Button(app.l10n.showAllServers) {
                            app.resetHomeCatchupHiddenServers()
                        }
                        .foregroundColor(palette.accent)
                        .listRowBackground(palette.surface)
                    }
                }
            }
            .scrollContentBackground(.hidden)
            .background(palette.bg)
            .navigationTitle(app.l10n.serversShownInAll)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button(app.l10n.t("Fermer", "Done")) {
                        showServerFilterSheet = false
                    }
                }
            }
        }
    }

    private func serverFilterChip(
        title: String,
        selected: Bool,
        iconURL: URL?,
        isHub: Bool,
        dotColor: Color?,
        excludedFromAll: Bool = false,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            HStack(spacing: 6) {
                if let iconURL {
                    CachedAsyncImage(url: iconURL, maxPixelSize: 48) { img in
                        img.resizable().scaledToFill()
                    } placeholder: {
                        Circle().fill(palette.surfaceElevated)
                    }
                    .frame(width: 16, height: 16)
                    .clipShape(Circle())
                } else if isHub {
                    RooftopLogoMark(size: 16)
                        .clipShape(Circle())
                } else if dotColor == nil {
                    Image(systemName: "globe")
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundColor(selected ? palette.accent : palette.textMuted)
                }
                Text(title)
                    .font(.ui(.caption, selected ? .bold : .semibold))
                    .foregroundColor(selected ? palette.textPrimary : palette.textSecondary)
                    .lineLimit(1)
                if excludedFromAll {
                    Image(systemName: "eye.slash")
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundColor(palette.textMuted)
                } else if let dotColor {
                    Circle().fill(dotColor).frame(width: 6, height: 6)
                }
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 6)
            .background(selected ? palette.accent.opacity(0.22) : palette.surface, in: Capsule())
            .overlay(Capsule().stroke(selected ? palette.accent.opacity(0.65) : palette.border, lineWidth: 1))
            .opacity(excludedFromAll ? 0.55 : 1.0)
        }
        .buttonStyle(.plain)
    }

    /// What there is to catch up on, with its hour and its count at the end of the line.
    private func row(at: Int64, badge: String?, badgeColor: Color, alignTop: Bool = false, @ViewBuilder _ what: () -> some View) -> some View {
        HStack(alignment: alignTop ? .top : .center, spacing: 12) {
            what()
            Spacer(minLength: 0)
            VStack(alignment: .trailing, spacing: 4) {
                if at > 0 {
                    Text(Self.when(at))
                        .font(.ui(.caption2))
                        .foregroundColor(palette.textMuted)
                }
                if let badge {
                    Text(badge)
                        .font(.ui(.caption2, .bold))
                        .foregroundColor(.white)
                        .padding(.horizontal, 7)
                        .padding(.vertical, 2)
                        .background(badgeColor, in: Capsule())
                }
            }
        }
        .padding(12)
        .background(palette.surface, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).stroke(palette.border, lineWidth: 1))
        .padding(.horizontal, 16)
    }

    private func hint(_ text: String) -> some View {
        Text(text)
            .font(.ui(.footnote))
            .foregroundColor(palette.textMuted)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(16)
            .background(palette.surface, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).stroke(palette.border, lineWidth: 1))
            .padding(.horizontal, 16)
    }

    private func actionHint(_ text: String, button: String, action: @escaping () -> Void) -> some View {
        HStack(spacing: 12) {
            Text(text)
                .font(.ui(.footnote))
                .foregroundColor(palette.textMuted)
                .multilineTextAlignment(.leading)
            Spacer(minLength: 0)
            Button(button, action: action)
                .font(.ui(.caption, .semibold))
                .foregroundColor(palette.textPrimary)
                .padding(.horizontal, 10)
                .padding(.vertical, 6)
                .background(palette.surfaceElevated, in: Capsule())
                .overlay(Capsule().stroke(palette.border, lineWidth: 1))
        }
        .padding(14)
        .background(palette.surface, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).stroke(palette.border, lineWidth: 1))
        .padding(.horizontal, 16)
    }

    /// The hour today, then « Yesterday », then the day.
    private static func when(_ at: Int64) -> String {
        let date = Date(timeIntervalSince1970: Double(at) / 1000)
        if Calendar.current.isDateInToday(date) { return date.formatted(date: .omitted, time: .shortened) }
        if Calendar.current.isDateInYesterday(date) { return yesterday.string(from: date).localizedCapitalized }
        return date.formatted(.dateTime.day().month(.defaultDigits))
    }

    private static let yesterday: DateFormatter = {
        let words = DateFormatter()
        words.dateStyle = .short
        words.timeStyle = .none
        words.doesRelativeDateFormatting = true
        return words
    }()
}
