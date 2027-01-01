import AVFoundation
import ImageIO
import PhotosUI
import SwiftUI
import UIKit
import UniformTypeIdentifiers

public struct ChatView: View {
    public let destination: ChatDestination

    /// Read by a small view of its own: read here, a push under way would draw the whole conversation again, for ever.
    @State private var way = WayBack()
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette

    @State private var draft = ""
    @State private var replyTo: ChatItem?
    @State private var editingItem: ChatItem?
    @State private var lastTypingSent = Date.distantPast
    @StateObject private var outgoing = OutgoingFiles()
    @State private var showAttachSheet = false
    @State private var showCameraCapture = false
    @State private var showFileImporter = false
    @State private var showGifPicker = false
    @State private var showPins = false
    @State private var showRoomSettings = false
    @State private var showSearch = false
    @State private var showingMentions = false
    @State private var showMembers = false
    @State private var showE2eeSheet = false
    @State private var showStyleSheet = false
    @State private var card: PersonCardTarget?
    @State private var showInfo = false
    @State private var leaveTarget: ConversationInfoTarget?
    @State private var viewing: ViewerAlbum?
    @State private var revealedSpoilers: Set<String> = []
    @State private var reportingItem: ChatItem?
    @State private var selectingText: SelectableText?
    /// Kept, never observed here: the list laying itself out is what changes it, and must not start over for that.
    @State private var bottom = BottomWatch()
    @State private var reactionPickerTarget: ChatItem?
    @State private var hasScrolledToInitialBottom = false
    @State private var hasSettledInitialScroll = false
    @State private var lastKnownNewestID: Int64 = 0
    @State private var scrollGen: UInt64 = 0
    @State private var scrollTask: Task<Void, Never>?
    @State private var guideBackTask: Task<Void, Never>?
    @State private var jumpToMessageID: Int64?
    @State private var pendingJumpMessageID: Int64?
    @State private var highlightedMessageID: Int64?
    @State private var isSettlingJump = false
    @State private var jumpSettleTask: Task<Void, Never>?
    @State private var highlightClearTask: Task<Void, Never>?
    @State private var wasHasNewer = false
    @State private var composerFocused = false
    /// The guide of the Lobby left for the keyboard: back only at the last message, where it moves nothing one reads.
    @State private var guideAway = false
    @State private var bannerCollapsedByScroll = false
    @State private var scrollPhaseInteracting = false
    @GestureState private var dragGestureActive = false
    @State private var olderMessagesAnchorID: Int64?
    @State private var knownHeldNonces: Set<String> = []

    private var isUserDragging: Bool {
        scrollPhaseInteracting || dragGestureActive
    }

    public init(destination: ChatDestination) {
        self.destination = destination
    }

    private var targetKey: String {
        switch destination {
        case .channel(_, let chID, _): return chID
        case .direct(let id, _, _): return id
        }
    }

    private var serverBase: String? {
        switch destination {
        case .channel(let url, _, _): return url
        case .direct: return nil
        }
    }

    private var isHome: Bool {
        if case .direct = destination { return true }
        return false
    }

    private var messages: [ChatItem] {
        app.readable(app.messages(for: destination), in: destination)
    }

    private var heldForTarget: [HeldSend] {
        app.outbox.items.filter { $0.isMessage(serverURL: serverBase, target: targetKey) }
    }

    private var hasAnyMessages: Bool {
        !messages.isEmpty || !heldForTarget.isEmpty
    }

    private var hasMore: Bool {
        app.hasMoreMessages(for: destination)
    }

    private var isDestinationEncrypted: Bool {
        app.isDestinationEncrypted(destination)
    }

    private var canToggleDmE2ee: Bool {
        if case .direct(let targetID, _, _) = destination {
            return app.canEnableDmE2ee(targetID)
        }
        return false
    }

    private var myID: String {
        isHome ? app.myAccountID : app.myMemberID
    }

    private var currentChannel: Channel? {
        if case .channel(_, let chID, _) = destination {
            return app.channels.first(where: { $0.id == chID || $0.textId == chID })
        }
        return nil
    }

    private var effectiveStyleView: ChatStyleView {
        let policy = ChatStyleView.fromWire(currentChannel?.stylePolicy)
        return RooftopChatStyleEngine.effectiveStyleView(app.chatStyleView, channelPolicy: policy)
    }

    private var roomPicture: String? { isHome ? nil : app.channels.roomPicture(targetKey) }

    private var roomBannerURL: URL? {
        guard !isHome, let banner = app.channels.roomBanner(targetKey) else { return nil }
        return RooftopConfig.fileURL(fileID: banner, serverBase: serverBase, isHome: false)
    }

    private var showRoomBanner: Bool {
        roomBannerURL != nil && !composerFocused && !bannerCollapsedByScroll
    }

    private var isSocketConnected: Bool {
        isHome ? app.homeConnected : app.serverConnected
    }

    /// The colour given to the room, made readable on this theme, as on the web and the desktop.
    private var channelRoomBg: String? {
        guard let bg = currentChannel?.bg, !bg.isEmpty else { return nil }
        return RooftopChatStyleEngine.adaptBgSurface(bg, isLight: palette.isLight).bg
    }

    /// Without a colour of its own, the room lets the page's ground through.
    private var ground: Color {
        channelRoomBg.flatMap { Color(hexString: $0) } ?? .clear
    }

    /// Under the name, where iPhone apps say it: nothing in the conversation moves when someone writes.
    private var subtitle: (text: String, live: Bool)? {
        if let typers = app.typingByTarget[targetKey], !typers.isEmpty {
            let who = isGroupOrRoom ? "\(typers.prefix(2).joined(separator: ", ")) " : ""
            return (who + app.l10n.t("écrit…", "is typing…"), true)
        }
        if let topic = channelTopic { return (topic, false) }
        switch destination {
        case .channel:
            return app.serverInfo.name.isEmpty ? nil : (app.serverInfo.name, false)
        case .direct(let id, _, let isGroup):
            if isGroup {
                guard let group = app.groups.first(where: { $0.id == id }) else { return nil }
                return ("\(group.people.count) \(app.l10n.members.lowercased())", false)
            }
            guard let friend = app.friends.first(where: { $0.id == id }) else { return nil }
            return (app.l10n.word(of: friend.effectiveStatus), false)
        }
    }

    private var isGroupOrRoom: Bool {
        if case .direct(_, _, let isGroup) = destination { return isGroup }
        return true
    }

    /// Two people talking: bubbles, one's own on the right.
    private func side(of authorID: String) -> DmSide? { isGroupOrRoom ? nil : authorID == myID ? .mine : .theirs }

    private var firstInfoStep: ConversationInfoView.Step {
        #if DEBUG
        if ProcessInfo.processInfo.environment["ROOFTOP_DEBUG_ROUTE"]?.hasPrefix("leave:") == true { return .leave }
        #endif
        return .none
    }

    private var infoTitle: String {
        isGroupOrRoom ? app.l10n.t("Infos du groupe", "Group info") : app.l10n.t("Infos", "Conversation info")
    }

    /// The room this conversation is, on the server on screen.
    private var room: Channel? {
        guard case .channel(let base, let id, _) = destination, base == app.activeServerURL else { return nil }
        return app.room(of: id)
    }

    private var channelTopic: String? {
        if case .channel(_, let chID, _) = destination {
            let t = app.channels.first(where: { $0.id == chID })?.topic?.trimmingCharacters(in: .whitespacesAndNewlines)
            return (t?.isEmpty == false) ? t : nil
        }
        return nil
    }

    /// In a conversation both may; in a room the server says who does.
    private var canPin: Bool {
        switch destination {
        case .channel(_, let chID, _):
            return app.channels.first(where: { $0.id == chID })?.caps?.pinMessages == true
        case .direct:
            return true
        }
    }

    private var activePins: [ChatItem] {
        isHome ? app.dmPinnedMessages : app.pinnedMessages
    }

    private var activeSearchResults: [ChatItem] {
        isHome ? app.dmSearchResults : app.searchResults
    }

    // Resolve only within the visible conversation. Prefer a full name over a shorter prefix.
    private func mentionTarget(in text: String) -> (name: String, id: String?)? {
        var best: (name: String, id: String?)?
        func consider(_ name: String, _ id: String) {
            guard !name.isEmpty,
                  let range = text.range(of: name, options: [.anchored, .caseInsensitive, .diacriticInsensitive]),
                  range.upperBound == text.endIndex || !text[range.upperBound].isLetter
                    && !text[range.upperBound].isNumber && text[range.upperBound] != "_",
                  text[range].count >= (best?.name.count ?? 0) else { return }
            let matched = String(text[range])
            let ambiguous = best?.name == matched && best?.id != id
            best = (matched, ambiguous ? nil : id)
        }
        switch destination {
        case .channel(let base, _, _):
            guard base == app.activeServerURL else { return nil }
            for member in app.members { consider(member.name, member.id) }
        case .direct(let id, _, let isGroup):
            if isGroup, let group = app.groups.first(where: { $0.id == id }) {
                for person in group.people { consider(person.name, person.id) }
            } else if let who = app.person(for: id) {
                consider(who.name, id)
                if let displayName = who.displayName { consider(displayName, id) }
            }
        }
        return best
    }

    private func openMention(_ id: String) {
        switch destination {
        case .channel(let base, _, _):
            guard base == app.activeServerURL, let member = app.member(for: id) else { return }
            card = PersonCardTarget(member, on: base)
        case .direct:
            guard let person = app.person(for: id) else { return }
            card = PersonCardTarget(person)
        }
    }

    private var mentionSuggestions: [MentionCandidate] {
        guard let active = MentionAutocomplete.activeQuery(in: draft) else { return [] }
        let pool: [MentionCandidate]
        switch destination {
        case .channel:
            pool = app.members
                .filter { $0.left != true && $0.banned != true && $0.id != app.myMemberID }
                .map { member in
                    MentionCandidate(
                        id: member.id,
                        name: member.name,
                        handle: member.handle,
                        avatar: member.avatar,
                        colorHex: member.color,
                        online: member.online,
                        status: member.status,
                        isHome: false
                    )
                }
        case .direct(let id, _, let isGroup):
            guard isGroup, let group = app.groups.first(where: { $0.id == id }) else { return [] }
            let friendsByID = Dictionary(uniqueKeysWithValues: app.friends.map { ($0.id, $0) })
            pool = group.people
                .filter { $0.id != app.myAccountID }
                .map { person in
                    let friend = friendsByID[person.id]
                    return MentionCandidate(
                        id: person.id,
                        name: person.name,
                        handle: nil,
                        avatar: person.avatar ?? friend?.avatar,
                        colorHex: friend?.color,
                        online: friend?.online ?? false,
                        status: friend?.status,
                        isHome: true
                    )
                }
        }
        return MentionAutocomplete.rank(query: active.query, candidates: pool, maxCount: 8)
    }

    private func dateHeaderLabel(for date: Date) -> String {
        let cal = Calendar.current
        if cal.isDateInToday(date) { return app.l10n.t("Aujourd'hui", "Today") }
        if cal.isDateInYesterday(date) { return app.l10n.t("Hier", "Yesterday") }
        return Self.dateHeaderFormatter.string(from: date)
    }

    public var body: some View {
        ScrollViewReader { proxy in
            VStack(spacing: 0) {
                if let voiceSession = app.voice.session {
                    inlineVoiceReturnBar(voiceSession)
                }
                if let roomBannerURL {
                    palette.surfaceElevated
                        .overlay { CachedAsyncImage(url: roomBannerURL, maxPixelSize: 1280) { $0.resizable().scaledToFill() } placeholder: { Color.clear } }
                        .frame(height: showRoomBanner ? 56 : 0)
                        .opacity(showRoomBanner ? 1 : 0)
                        .clipped()
                        .animation(.easeOut(duration: 0.2), value: showRoomBanner)
                        .accessibilityHidden(true)
                }
                if !isHome, app.isLobby(targetKey, on: serverBase) { LobbyGuide(inChat: true, away: guideAway) }

                ZStack(alignment: .bottomTrailing) {
                    ScrollView {
                        LazyVStack(alignment: .leading, spacing: 6) {
                            if hasMore {
                                Button {
                                    olderMessagesAnchorID = messages.first?.id
                                    app.loadOlderMessages(for: destination)
                                } label: {
                                    Text(app.l10n.loadOlder)
                                        .font(.ui(.caption, .semibold))
                                        .foregroundColor(palette.accent)
                                        .frame(maxWidth: .infinity)
                                        .padding(.vertical, 10)
                                }
                            }

                            if !hasAnyMessages {
                                if app.isLoadingHistory(for: destination) {
                                    ChatLoadingSkeletonView(
                                        connectingLabel: isSocketConnected ? nil : app.l10n.t("Connexion…", "Connecting…")
                                    )
                                } else {
                                    VStack(spacing: 8) {
                                        Image(systemName: isHome ? "bubble.left.and.bubble.right" : "number")
                                            .font(.icon(.title2))
                                            .foregroundColor(palette.textMuted)
                                        Text(app.l10n.noMessagesYet)
                                            .font(.ui(.subheadline))
                                            .foregroundColor(palette.textMuted)
                                    }
                                    .frame(maxWidth: .infinity)
                                    .padding(.top, 80)
                                }
                            } else {
                                ForEach(Array(messages.enumerated()), id: \.element.id) { index, item in
                                    let prev = index > 0 ? messages[index - 1] : nil
                                    let showDateDivider = prev == nil || !Calendar.current.isDate(item.date, inSameDayAs: prev!.date)
                                    let compact = !showDateDivider
                                        && prev != nil
                                        && prev?.authorID == item.authorID
                                        && item.reply == nil
                                        && !item.isSystem
                                        && prev?.isSystem == false
                                        && !item.isAcross && prev?.isAcross == false
                                        && (item.at - (prev?.at ?? 0)) < 300_000
                                    // Keep one container per ForEach element so LazyVStack maintains stable 1:1 row indices.
                                    VStack(alignment: .leading, spacing: 0) {
                                        if showDateDivider {
                                            HStack(spacing: 10) {
                                                Rectangle().fill(palette.border).frame(height: 1)
                                                Text(dateHeaderLabel(for: item.date))
                                                    .font(.ui(.caption2, .semibold))
                                                    .foregroundColor(palette.textMuted)
                                                    .fixedSize()
                                                Rectangle().fill(palette.border).frame(height: 1)
                                            }
                                            .padding(.vertical, 8)
                                        }
                                        messageRow(item, compact: compact, proxy: proxy)
                                            .modifier(SwipeToReplyModifier(direct: isHome, onChannels: {
                                                way.back()
                                                app.selectedTab = .servers
                                            }) {
                                                UIImpactFeedbackGenerator(style: .light).impactOccurred()
                                                startReply(to: item)
                                            })
                                    }
                                    .id(item.id)
                                }
                            }

                            HeldMessages(
                                outbox: app.outbox, courier: app.courier, serverURL: serverBase, target: targetKey,
                                styleView: effectiveStyleView, roomBg: channelRoomBg, bubbles: !isGroupOrRoom,
                                follows: messages.last.map { $0.authorID == myID && !$0.isSystem && Date().timeIntervalSince($0.date) < 300 } ?? false
                            )

                            Color.clear
                                .frame(height: 8)
                                .id("BOTTOM_ANCHOR")
                                .modifier(LegacyBottomAnchorReader(
                                    enabled: roomBannerURL != nil,
                                    onAppearBottom: {
                                        bottom.set(true)
                                        if app.hasNewerMessages(for: destination) && !isSettlingJump && pendingJumpMessageID == nil {
                                            app.loadNewerMessages(for: destination)
                                        }
                                    },
                                    onDisappearBottom: { bottom.set(false) }
                                ))
                        }
                        .padding(.horizontal, 12)
                        .padding(.top, 8)
                        // Few messages sit just above where one writes. Tall rooms skip minHeight so viewport
                        // height updates never force a LazyVStack relayout pass (3493 + scroll-loop fix).
                        .frame(
                            minHeight: bottom.shortListMinHeight(
                                hasAnyMessages: hasAnyMessages,
                                itemCount: messages.count + heldForTarget.count
                            ),
                            alignment: hasAnyMessages ? .bottom : .top
                        )
                    }
                    .coordinateSpace(name: "chatScroll")
                    .modifier(ChatScrollMetricsModifier(onMetrics: handleScrollMetrics))
                    .modifier(ChatScrollPhaseModifier(onInteractingChanged: { interacting in
                        scrollPhaseInteracting = interacting
                        if interacting {
                            cancelPendingScrolls()
                            if isSettlingJump {
                                jumpSettleTask?.cancel()
                                jumpSettleTask = nil
                                isSettlingJump = false
                            }
                        }
                    }))
                    .background(GeometryReader { vp in
                        Color.clear
                            .onAppear { updateViewportHeight(vp.size.height) }
                            .onChange(of: vp.size.height) { updateViewportHeight($0) }
                    })
                    .onPreferenceChange(BottomAnchorMaxYKey.self) { maxY in
                        if #available(iOS 18.0, *) { return }
                        let vpH = bottom.viewportHeight
                        guard roomBannerURL != nil, vpH > 0 else { return }
                        let distance = maxY.map { $0 - vpH }
                        let next = ChatScrollLogic.nextBannerCollapsed(
                            current: bannerCollapsedByScroll,
                            distanceFromBottom: distance,
                            contentHeight: bottom.contentHeight,
                            visibleHeight: vpH,
                            hasSettledInitialScroll: hasSettledInitialScroll
                        )
                        if next != bannerCollapsedByScroll {
                            bannerCollapsedByScroll = next
                        }
                    }
                    .onChange(of: targetKey) { _ in
                        cancelPendingScrolls()
                        cancelJump()
                        highlightClearTask?.cancel()
                        highlightClearTask = nil
                        highlightedMessageID = nil
                        bannerCollapsedByScroll = false
                        bottom.resetForConversationSwitch()
                        hasScrolledToInitialBottom = false
                        hasSettledInitialScroll = false
                        wasHasNewer = app.hasNewerMessages(for: destination)
                        olderMessagesAnchorID = nil
                        scrollPhaseInteracting = false
                        lastKnownNewestID = messages.last?.id ?? 0
                        knownHeldNonces = Set(heldForTarget.map(\.nonce))
                        guideAway = false
                    }
                    .scrollDismissesKeyboard(.interactively)
                    .modifier(ChatScrollAnchorModifier())
                    .background(ground)
                    .background(WayBackReader(way: way))
                    .simultaneousGesture(
                        DragGesture(minimumDistance: 6)
                            .updating($dragGestureActive) { _, active, _ in
                                active = true
                            }
                            .onChanged { _ in
                                cancelPendingScrolls()
                                if isSettlingJump {
                                    jumpSettleTask?.cancel()
                                    jumpSettleTask = nil
                                    isSettlingJump = false
                                }
                            }
                    )
                    .onChange(of: messages.count) { count in
                        handleMessagesCountChange(count, proxy: proxy)
                    }
                    .onChange(of: messages.first?.id) { _ in
                        if landPendingJumpIfLoaded(proxy: proxy) {
                            olderMessagesAnchorID = nil
                            return
                        }
                        if let anchorID = olderMessagesAnchorID {
                            olderMessagesAnchorID = nil
                            let visible = messages.map(\.id)
                            let target = ChatScrollLogic.resolveAnchorTarget(savedID: anchorID, visibleIDs: visible)?.id ?? anchorID
                            scheduleScroll(proxy: proxy, target: target, anchor: .top, animated: false, delayMs: 0)
                        }
                    }
                    .onChange(of: app.aroundMissID(for: destination)) { missID in
                        handleAroundMiss(missID)
                    }
                    .onChange(of: messages.last?.id) { newLast in
                        let nextID = newLast ?? 0
                        let prevID = lastKnownNewestID
                        if nextID > lastKnownNewestID { lastKnownNewestID = nextID }
                        let nowHasNewer = app.hasNewerMessages(for: destination)
                        let finishedForwardPaging = wasHasNewer && !nowHasNewer
                        wasHasNewer = nowHasNewer
                        guard nextID > prevID, hasScrolledToInitialBottom else { return }
                        guard !shouldSuppressBottomSnap && !finishedForwardPaging && !isUserDragging else { return }
                        if bottom.isNear {
                            scheduleScrollToBottom(proxy: proxy, animated: true, delayMs: 0)
                        }
                    }
                    .onChange(of: app.hasNewerMessages(for: destination)) { hasNewer in
                        if hasNewer { wasHasNewer = true }
                    }
                    .onChange(of: heldForTarget.map(\.nonce)) { currentNonces in
                        let previous = knownHeldNonces
                        knownHeldNonces = Set(currentNonces)
                        // Only auto-scroll when a brand-new pending message is appended (never when a newer one settles while an older one remains).
                        if let last = currentNonces.last, !previous.contains(last) {
                            cancelJump()
                            if app.hasNewerMessages(for: destination) {
                                app.jumpToPresent(for: destination)
                            }
                            hasScrolledToInitialBottom = true
                            hasSettledInitialScroll = true
                            scheduleScrollToBottom(proxy: proxy, animated: true, delayMs: 0)
                        }
                    }
                    // Where it stands is said under the message: what is said may take more room than before.
                    .onReceive(app.courier.$revision.dropFirst()) { _ in
                        guard ChatScrollLogic.shouldScrollOnCourierRevision(
                            hasHeldForTarget: !heldForTarget.isEmpty,
                            isNearBottom: bottom.isNear,
                            suppressBottomSnap: shouldSuppressBottomSnap,
                            isUserDragging: isUserDragging
                        ) else { return }
                        scheduleScrollToBottom(proxy: proxy, animated: false, delayMs: 0)
                    }
                    // The files about to leave take their room over the last messages, which stay in sight.
                    .onChange(of: outgoing.items.count) { _ in
                        guard bottom.isNear && !shouldSuppressBottomSnap && !isUserDragging else { return }
                        scheduleScrollToBottom(proxy: proxy, animated: true, delayMs: 120)
                    }
                    .onChange(of: jumpToMessageID) { targetID in
                        guard let targetID else { return }
                        jumpToMessageID = nil
                        startJump(to: targetID, proxy: proxy)
                    }
                    .onChange(of: app.pendingJumpTarget) { pending in
                        guard let pending, pending.key == targetKey else { return }
                        app.pendingJumpTarget = nil
                        startJump(to: pending.messageID, proxy: proxy)
                    }
                    .onReceive(bottom.$isNear) { if $0 { bringGuideBack(proxy) } }
                    .onChange(of: composerFocused) { focused in
                        if focused { guideAway = true } else { bringGuideBack(proxy) }
                        if focused && bottom.isNear && !shouldSuppressBottomSnap && !isUserDragging {
                            scheduleScrollToBottom(proxy: proxy, animated: true, delayMs: 150)
                        }
                    }
                    .onAppear {
                        draft = app.draft(for: destination)
                        knownHeldNonces = Set(heldForTarget.map(\.nonce))
                        app.openChat(destination)
                        let currentLastID = messages.last?.id ?? 0
                        if currentLastID > lastKnownNewestID { lastKnownNewestID = currentLastID }
                        if let pending = app.pendingJumpTarget, pending.key == targetKey {
                            app.pendingJumpTarget = nil
                            startJump(to: pending.messageID, proxy: proxy)
                        } else if !hasScrolledToInitialBottom && hasAnyMessages && !shouldSuppressBottomSnap {
                            // Returning from a pushed screen (e.g. RoomSettingsView) already has hasScrolledToInitialBottom == true
                            // and must preserve the reader's scroll position. On first open, align to bottom immediately
                            // without animation (iOS 18+ defaultScrollAnchor already lands there; iOS 16-17 snaps once).
                            hasScrolledToInitialBottom = true
                            scheduleInitialBottomSettle(proxy: proxy)
                        }
                        #if DEBUG
                        if ProcessInfo.processInfo.environment["ROOFTOP_DEBUG_FOCUS_COMPOSER"] == "1" {
                            DispatchQueue.main.asyncAfter(deadline: .now() + 0.9) {
                                composerFocused = true
                            }
                        }
                        #endif
                    }
                    .onDisappear {
                        cancelPendingScrolls()
                        cancelJump()
                        highlightClearTask?.cancel()
                        highlightClearTask = nil
                        if editingItem == nil {
                            app.setDraft(draft, for: destination)
                        }
                        app.closeChat(destination)
                    }

                    if hasAnyMessages {
                        bottomOverlayButton(proxy: proxy)
                    }
                }
            }
            // Native iOS safeAreaInset guarantees the composer ALWAYS stays cleanly above the iOS keyboard (fixes taj's bug permanently!).
            .safeAreaInset(edge: .bottom, spacing: 0) {
                if isHome && app.dmRequests.contains(where: { $0.from == targetKey && $0.mode == "history" }) {
                    Text(app.l10n.t("Historique en lecture seule", "Read-only history"))
                        .foregroundColor(palette.textSecondary).padding()
                } else {
                    composerBar(proxy: proxy)
                }
            }
            // Under the title too: with something above the messages, their own ground no longer reaches it.
            .screenGround()
        }
        .navigationTitle(destination.title)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(.hidden, for: .tabBar)
        .toolbar {
            ToolbarItem(placement: .principal) {
                VStack(spacing: 1) {
                    HStack(spacing: 5) {
                        RoomPicture(fileID: roomPicture, serverBase: serverBase, size: RooftopGlyph.channelHeaderIcon)
                        Text(destination.title)
                            .font(.ui(.headline))
                            .foregroundColor(palette.textPrimary)
                            .lineLimit(1)
                        if isDestinationEncrypted {
                            Button { showE2eeSheet = true } label: {
                                HStack(spacing: 3) {
                                    Image(systemName: "lock.shield.fill")
                                        .font(.icon(size: 10, weight: .bold))
                                    Text("E2EE")
                                        .font(.ui(size: 10, weight: .bold))
                                }
                                .foregroundColor(palette.success)
                                .padding(.horizontal, 6)
                                .padding(.vertical, 2)
                                .background(palette.success.opacity(0.16), in: Capsule())
                                .overlay(Capsule().stroke(palette.success.opacity(0.45), lineWidth: 1))
                            }
                            .buttonStyle(.plain)
                        }
                    }
                    if let subtitle {
                        Text(subtitle.text)
                            .font(.ui(.caption2))
                            .foregroundColor(subtitle.live ? palette.accent : palette.textMuted)
                            .lineLimit(1)
                    }
                }
                .contentShape(Rectangle())
                .onTapGesture { if isHome { showInfo = true } }
                .accessibilityAction(named: infoTitle) { if isHome { showInfo = true } }
            }
            ToolbarItemGroup(placement: .navigationBarTrailing) {
                if canToggleDmE2ee || isDestinationEncrypted {
                    Button { showE2eeSheet = true } label: {
                        Image(systemName: isDestinationEncrypted ? "lock.shield.fill" : "lock.open")
                            .foregroundColor(isDestinationEncrypted ? palette.success : palette.textSecondary)
                    }
                }
                if case .direct(let targetID, let title, _) = destination, targetID != RooftopConfig.supportBotID {
                    Button {
                        UIImpactFeedbackGenerator(style: .medium).impactOccurred()
                        app.startDMCall(targetID: targetID, title: title)
                        app.showVoiceStage = true
                    } label: {
                        Image(systemName: "phone.fill")
                    }
                }
                if case .channel = destination {
                    Button { showMembers = true } label: {
                        Image(systemName: "person.2")
                    }
                }
                // The rest behind one button: five icons in a row left no room for the name of the person.
                Menu {
                    if let room {
                        RoomNotifyMenu(roomID: room.id)
                        Divider()
                    }
                    if isHome {
                        Button { showInfo = true } label: {
                            Label(infoTitle, systemImage: "info.circle")
                        }
                    }
                    if !isHome {
                        Button {
                            app.requestRecentMentions()
                            showingMentions = true
                        } label: {
                            Label(app.l10n.t("Mentions récentes", "Recent mentions"), systemImage: "at")
                        }
                    }
                    Button { showSearch = true } label: {
                        Label(app.l10n.t("Rechercher", "Search"), systemImage: "magnifyingglass")
                    }
                    Button {
                        app.fetchPins(for: destination)
                        showPins = true
                    } label: {
                        Label(app.l10n.pinnedMessages, systemImage: "pin")
                    }
                    if app.translateOn && !isDestinationEncrypted {
                        Toggle(isOn: Binding(
                            get: { app.autoTranslateTargets.contains(targetKey) },
                            set: { _ in app.toggleAutoTranslate(for: targetKey) }
                        )) {
                            Label(app.l10n.t("Traduire les messages", "Translate messages"), systemImage: "globe")
                        }
                    }
                    if room != nil {
                        Button { showRoomSettings = true } label: {
                            Label(app.l10n.t("Réglages du salon", "Room settings"), systemImage: "gearshape")
                        }
                    }
                    if case .direct(_, _, true) = destination {
                        Divider()
                        Button(role: .destructive) {
                            leaveTarget = ConversationInfoTarget(destination: destination, step: .leave)
                        } label: {
                            Label(app.l10n.t("Quitter le groupe", "Leave group"), systemImage: "rectangle.portrait.and.arrow.right")
                        }
                    }
                } label: {
                    Image(systemName: "ellipsis")
                }
                .accessibilityLabel(app.l10n.t("Plus", "More"))
            }
        }
        .fullScreenCover(isPresented: $showCameraCapture) {
            CameraCaptureSheet(
                onCapturePhoto: { image in
                    showCameraCapture = false
                    attachCapturedPhoto(image)
                },
                onCaptureVideo: { videoURL in
                    showCameraCapture = false
                    attachCapturedVideo(videoURL)
                },
                onCancel: { showCameraCapture = false }
            )
            .ignoresSafeArea()
        }
        .sheet(isPresented: $showAttachSheet) {
            AttachmentPickerSheet(
                maxSelection: max(1, outgoing.room),
                showGif: isHome || app.serverInfo.gifs != false,
                showWizz: isHome && app.friends.first(where: { $0.id == targetKey })?.official != true,
                canSendWizz: app.canSendDmWizz(targetKey),
                onCommitPhotos: { items, hd, caption in
                    if !caption.isEmpty {
                        draft = draft.isEmpty ? caption : "\(draft)\n\(caption)"
                    }
                    attachPhotos(items, hd: hd)
                },
                onOpenCamera: { openCamera() },
                onOpenFiles: { showFileImporter = true },
                onOpenGif: { showGifPicker = true },
                onSendWizz: { app.sendWizz(in: destination) }
            )
        }
        // A file picked for one conversation never leaves in another.
        .onChange(of: targetKey) { _ in outgoing.clear() }
        .fileImporter(isPresented: $showFileImporter, allowedContentTypes: [.data, .pdf, .image, .movie, .audio, .plainText, .zip], allowsMultipleSelection: true) { result in
            if case .success(let urls) = result {
                for url in urls.prefix(max(0, outgoing.room)) {
                    attachFile(url)
                }
            }
        }
        .navigationDestination(isPresented: $showRoomSettings) {
            if let room { RoomSettingsView(roomID: room.id) { way.back() } }
        }
        .sheet(isPresented: $showGifPicker) {
            GifPickerSheet { gif in
                app.sendMessage(to: destination, text: gif.messageText)
            }
        }
        .sheet(item: $selectingText) { SelectTextSheet(text: $0.text) }
        .sheet(item: $reactionPickerTarget) { target in
            EmojiPickerSheet(
                serverEmojis: isHome ? [] : app.activeServerEmojis,
                serverBase: serverBase
            ) { emoji in
                let dest = destination
                let msgID = target.id
                reactionPickerTarget = nil
                DispatchQueue.main.async {
                    app.react(in: dest, messageID: msgID, emoji: emoji)
                }
            }
        }
        .fullScreenCover(item: $viewing) { album in
            MediaViewer(album: album, app: app, serverBase: serverBase, isHome: isHome)
        }
        .sheet(item: $card) { PersonCard(target: $0) }
        #if DEBUG
        .task { await debugInside() }
        #endif
        .sheet(item: $leaveTarget) { target in
            ConversationInfoView(destination: target.destination, step: target.step) { way.back() }
        }
        .sheet(isPresented: $showInfo) { ConversationInfoView(destination: destination, step: firstInfoStep) { way.back() } }
        .sheet(isPresented: $showPins) {
            pinnedMessagesSheet
        }
        .sheet(isPresented: $showingMentions, onDismiss: { app.clearRecentMentions() }) {
            NavigationStack {
                mentionsList
                    .navigationTitle(app.l10n.t("Mentions récentes", "Recent mentions"))
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar {
                        ToolbarItem(placement: .confirmationAction) {
                            Button(app.l10n.done) { showingMentions = false }
                        }
                    }
            }
        }
        .sheet(isPresented: $showSearch) {
            searchMessagesSheet
        }
        .sheet(isPresented: $showMembers) {
            serverMembersSheet
        }
        .sheet(isPresented: $showE2eeSheet) {
            E2eeSessionSheet(destination: destination)
        }
        .sheet(isPresented: $showStyleSheet) {
            ChatStyleSheetView(sampleDraft: draft)
        }
        .sheet(isPresented: $app.showE2eeVaultSheet) {
            E2eeVaultSheet()
        }
        .confirmationDialog(app.l10n.report, isPresented: Binding(get: { reportingItem != nil }, set: { if !$0 { reportingItem = nil } })) {
            ForEach(ReportReason.allCases) { why in
                Button(why.label(app.l10n), role: .destructive) {
                    if let item = reportingItem {
                        switch destination {
                        case .channel(_, let chID, _):
                            app.placeSocket.sendReport(why: why.rawValue, channel: chID, messageID: item.id, memberID: item.authorID)
                        case .direct:
                            // Its author, also in a group: the server knows people, not groups.
                            app.homeSocket.report(with: item.authorID, why: why.rawValue, noteID: item.id)
                        }
                    }
                    reportingItem = nil
                }
            }
            Button(app.l10n.cancel, role: .cancel) { reportingItem = nil }
        }
    }

    private func cancelPendingScrolls() {
        scrollGen &+= 1
        scrollTask?.cancel()
        scrollTask = nil
        guideBackTask?.cancel()
        guideBackTask = nil
    }

    private func scheduleScroll<ID: Hashable & Sendable>(
        proxy: ScrollViewProxy,
        target: ID,
        anchor: UnitPoint,
        animated: Bool,
        delayMs: Int
    ) {
        scrollGen &+= 1
        let gen = scrollGen
        scrollTask?.cancel()
        scrollTask = Task { @MainActor in
            if delayMs > 0 {
                try? await Task.sleep(for: .milliseconds(delayMs))
            } else {
                await Task.yield()
            }
            guard !Task.isCancelled, scrollGen == gen, !isUserDragging else { return }
            if animated {
                withAnimation(.easeOut(duration: 0.18)) {
                    proxy.scrollTo(target, anchor: anchor)
                }
            } else {
                var tx = Transaction()
                tx.disablesAnimations = true
                withTransaction(tx) {
                    proxy.scrollTo(target, anchor: anchor)
                }
            }
        }
    }

    private func scheduleScrollToBottom(proxy: ScrollViewProxy, animated: Bool, delayMs: Int) {
        scrollGen &+= 1
        let gen = scrollGen
        scrollTask?.cancel()
        scrollTask = Task { @MainActor in
            if delayMs > 0 {
                try? await Task.sleep(for: .milliseconds(delayMs))
            } else {
                await Task.yield()
            }
            guard !Task.isCancelled, scrollGen == gen, !shouldSuppressBottomSnap, !isUserDragging else { return }
            if animated {
                withAnimation(.easeOut(duration: 0.18)) {
                    proxy.scrollTo("BOTTOM_ANCHOR", anchor: .bottom)
                }
            } else {
                var tx = Transaction()
                tx.disablesAnimations = true
                withTransaction(tx) {
                    proxy.scrollTo("BOTTOM_ANCHOR", anchor: .bottom)
                }
            }
            hasSettledInitialScroll = true
        }
    }

    private func scheduleInitialBottomSettle(proxy: ScrollViewProxy) {
        scrollGen &+= 1
        let gen = scrollGen
        scrollTask?.cancel()
        scrollTask = Task { @MainActor in
            await Task.yield()
            guard !Task.isCancelled, scrollGen == gen, !shouldSuppressBottomSnap, !isUserDragging else { return }
            if #available(iOS 18.0, *) {
                // On iOS 18+, `defaultScrollAnchor(.bottom, for: .initialOffset)` anchors Frame 0.
                // Only snap if the scroll view actually landed away from bottom (e.g., after uncached skeleton).
                if !bottom.isNear {
                    var tx = Transaction()
                    tx.disablesAnimations = true
                    withTransaction(tx) {
                        proxy.scrollTo("BOTTOM_ANCHOR", anchor: .bottom)
                    }
                }
            } else {
                var tx = Transaction()
                tx.disablesAnimations = true
                withTransaction(tx) {
                    proxy.scrollTo("BOTTOM_ANCHOR", anchor: .bottom)
                }
            }
            hasSettledInitialScroll = true
        }
    }

    /// Once the keyboard is down and the messages stand still.
    private func bringGuideBack(_ proxy: ScrollViewProxy) {
        guard guideAway else { return }
        let gen = scrollGen
        guideBackTask?.cancel()
        guideBackTask = Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(350))
            guard !Task.isCancelled, scrollGen == gen, guideAway, !composerFocused, !isUserDragging, bottom.isNear else { return }
            guideAway = false
            guard !isHome, app.isLobby(targetKey, on: serverBase) else { return }
            scheduleScrollToBottom(proxy: proxy, animated: false, delayMs: 0)
        }
    }

    private func updateViewportHeight(_ raw: CGFloat) {
        bottom.updateViewportHeight(raw)
    }

    private func handleScrollMetrics(_ metrics: ChatScrollMetrics) {
        bottom.updateMetrics(contentHeight: metrics.contentHeight, visibleHeight: metrics.visibleHeight)
        let near = ChatScrollLogic.isNearBottom(distanceFromBottom: metrics.distanceFromBottom)
        bottom.set(near)
        if near && app.hasNewerMessages(for: destination) && !isSettlingJump && pendingJumpMessageID == nil {
            app.loadNewerMessages(for: destination)
        }
        if roomBannerURL != nil {
            let nextCollapsed = ChatScrollLogic.nextBannerCollapsed(
                current: bannerCollapsedByScroll,
                distanceFromBottom: metrics.distanceFromBottom,
                contentHeight: metrics.contentHeight,
                visibleHeight: metrics.visibleHeight,
                hasSettledInitialScroll: hasSettledInitialScroll
            )
            if nextCollapsed != bannerCollapsedByScroll {
                bannerCollapsedByScroll = nextCollapsed
            }
        }
    }

    // MARK: - Inline Voice Return Bar (Never Collides with Composer)

    private func inlineVoiceReturnBar(_ session: ActiveVoiceSession) -> some View {
        HStack(spacing: 10) {
            Button {
                app.showVoiceStage = true
            } label: {
                HStack(spacing: 6) {
                    Circle()
                        .fill(session.connected ? palette.success : palette.warning)
                        .frame(width: 8, height: 8)
                    Text(session.label)
                        .font(.ui(.caption, .semibold))
                        .foregroundColor(palette.textPrimary)
                        .lineLimit(1)
                    VoiceTimerText(session: session)
                        .font(.ui(.caption2))
                        .foregroundColor(palette.textMuted)
                }
            }
            .buttonStyle(.plain)
            Spacer()
            Button {
                Task { await app.voice.toggleMute() }
            } label: {
                Image(systemName: session.muted ? "mic.slash.fill" : "mic.fill")
                    .font(.icon(.caption, .bold))
                    .foregroundColor(session.muted ? .white : palette.textPrimary)
                    .frame(width: 28, height: 28)
                    .background(session.muted ? palette.danger : palette.surfaceElevated, in: Circle())
            }
            Button {
                Task { await app.voice.leave() }
            } label: {
                Image(systemName: "phone.down.fill")
                    .font(.icon(.caption, .bold))
                    .foregroundColor(.white)
                    .frame(width: 28, height: 28)
                    .background(palette.danger, in: Circle())
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 6)
        .background(palette.surface)
        .overlay(alignment: .bottom) { Divider().background(palette.border) }
    }

    private func mentionSuggestionsPopup(_ suggestions: [MentionCandidate]) -> some View {
        MentionSuggestionsPopup(
            suggestions: suggestions,
            serverBase: serverBase,
            onSelect: { candidate in
                draft = MentionAutocomplete.apply(candidate, to: draft)
                UIImpactFeedbackGenerator(style: .light).impactOccurred()
            }
        )
    }

    // MARK: - Native Composer Bar

    private func composerBar(proxy: ScrollViewProxy) -> some View {
        VStack(spacing: 0) {
            Divider().background(palette.border)

            if !mentionSuggestions.isEmpty {
                mentionSuggestionsPopup(mentionSuggestions)
            }

            if let reply = replyTo {
                HStack(spacing: 8) {
                    Rectangle().fill(palette.accent).frame(width: 3, height: 22).cornerRadius(2)
                    Text("\(app.l10n.reply) \(reply.authorName): \(reply.text)")
                        .font(.ui(.caption))
                        .foregroundColor(palette.textSecondary)
                        .lineLimit(1)
                    Spacer()
                    Button { replyTo = nil } label: {
                        Image(systemName: "xmark.circle.fill").foregroundColor(palette.textMuted)
                    }
                }
                .padding(.horizontal, 14)
                .padding(.top, 8)
            }

            if let editing = editingItem {
                HStack(spacing: 8) {
                    Image(systemName: "pencil").font(.icon(.caption)).foregroundColor(palette.accent)
                    Text("\(app.l10n.edit): \(editing.text)")
                        .font(.ui(.caption))
                        .foregroundColor(palette.textSecondary)
                        .lineLimit(1)
                    Spacer()
                    Button {
                        editingItem = nil
                        draft = app.draft(for: destination)
                    } label: {
                        Image(systemName: "xmark.circle.fill").foregroundColor(palette.textMuted)
                    }
                }
                .padding(.horizontal, 14)
                .padding(.top, 8)
            }

            if !outgoing.items.isEmpty {
                OutgoingFilesTray(files: outgoing) {
                    composerFocused = false
                    showAttachSheet = true
                }
            }

            if MessageLength.isOver(draft) {
                Text("\(MessageLength.count(draft).formatted()) / \(RooftopConfig.messageMaxChars.formatted())")
                    .font(.ui(.caption, .semibold))
                    .foregroundColor(palette.danger)
                    .frame(maxWidth: .infinity, alignment: .trailing)
                    .padding(.horizontal, 14)
                    .padding(.top, 8)
            }

            HStack(alignment: .bottom, spacing: 8) {
                Button {
                    composerFocused = false
                    showAttachSheet = true
                } label: {
                    Image(systemName: "plus")
                        .font(.icon(size: 19, weight: .bold))
                        .foregroundColor(palette.textPrimary)
                        .frame(width: 44, height: 44)
                        .background(palette.surfaceElevated, in: Circle())
                        .overlay(Circle().stroke(palette.border, lineWidth: 1))
                }
                .buttonStyle(.plain)
                .accessibilityLabel(app.l10n.t("Joindre", "Attach"))

                let composerSurfaces = RooftopMessageTextView.chatSurfaces(for: palette)
                let composerResolved = RooftopChatStyleEngine.resolveStyleForView(
                    app.myStyle,
                    primaryHex: app.myProfileColor ?? app.myColor,
                    view: .full,
                    isLight: palette.isLight,
                    surfaces: composerSurfaces
                )
                let styleActive = composerResolved.expressive
                let styleTintColor = Color(hexString: composerResolved.accent) ?? palette.accent
                Button {
                    composerFocused = false
                    showStyleSheet = true
                } label: {
                    Text("Aa")
                        .font(.ui(size: 14, weight: .bold))
                        .foregroundColor(styleActive ? styleTintColor : palette.textSecondary)
                        .frame(width: 32, height: 32)
                        .background(
                            styleActive ? palette.accentSoft : Color.clear,
                            in: RoundedRectangle(cornerRadius: 9, style: .continuous)
                        )
                }
                .buttonStyle(.plain)
                .padding(.bottom, 3)

                if app.translateOn {
                    DraftTranslateButton(destination: destination, draft: $draft, sealed: editingItem?.isEncrypted == true) { composerFocused = false }
                        .id(destination.draftKey)
                        .padding(.bottom, 3)
                }

                let composerInlineStyle: ComposerInlineStyle? = styleActive ? ComposerInlineStyle(
                    resolved: composerResolved,
                    surfaces: composerSurfaces,
                    isLight: palette.isLight,
                    baseSize: 17,
                    t1: UIColor(palette.textPrimary),
                    t2: UIColor(palette.textSecondary),
                    t3: UIColor(palette.textMuted)
                ) : nil
                let composerFrameOpen = composerResolved.frameOpen.trimmingCharacters(in: .whitespaces)
                let composerFrameClose = composerResolved.frameClose.trimmingCharacters(in: .whitespaces)
                let composerFrameColor = Color(hexString: composerResolved.frameColor) ?? styleTintColor
                let composerCursorTint = (styleActive && composerResolved.mode != .plain) ? styleTintColor : palette.accent

                HStack(alignment: .top, spacing: 2) {
                    if !composerFrameOpen.isEmpty {
                        Text(composerFrameOpen)
                            .font(.ui(size: 16, weight: .semibold))
                            .foregroundColor(composerFrameColor.opacity(draft.isEmpty ? 0.45 : 1.0))
                            .padding(.top, 8)
                            .padding(.leading, 2)
                    }
                    PasteAwareTextView(
                        text: $draft,
                        isFocused: $composerFocused,
                        placeholder: app.l10n.messagePlaceholder,
                        textColor: UIColor(palette.textPrimary),
                        placeholderColor: UIColor(palette.textMuted),
                        tintColor: UIColor(composerCursorTint),
                        font: RooftopFont.uiFont(.regular, size: 17, style: .body),
                        minHeight: 36,
                        maxHeight: 120,
                        acceptsImages: true,
                        inlineStyle: composerInlineStyle,
                        onPasteImages: { imgs in
                            attachPasted(imgs)
                        }
                    )
                    if !composerFrameClose.isEmpty {
                        Text(composerFrameClose)
                            .font(.ui(size: 16, weight: .semibold))
                            .foregroundColor(composerFrameColor.opacity(draft.isEmpty ? 0.45 : 1.0))
                            .padding(.top, 8)
                            .padding(.trailing, 2)
                    }
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 2)
                .background(palette.surfaceElevated, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 20, style: .continuous)
                        .stroke(composerFocused ? palette.accent.opacity(0.6) : palette.border, lineWidth: 1)
                )
                .onChange(of: draft) { val in
                    if editingItem == nil {
                        app.setDraft(val, for: destination)
                    }
                    if !val.isEmpty && Date().timeIntervalSince(lastTypingSent) > 3.0 {
                        lastTypingSent = Date()
                        app.sendTyping(in: destination)
                    }
                }

                let hasText = !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                // Never allow sending while a picked video/file is still preparing, or the caption would leave without it.
                let canSend = editingItem != nil ? hasText : (!outgoing.busy && (hasText || outgoing.hasReady))
                Button {
                    submitDraft(proxy: proxy)
                } label: {
                    Image(systemName: editingItem != nil ? "checkmark.circle.fill" : "arrow.up.circle.fill")
                        .font(.icon(size: 32))
                        .foregroundColor(canSend ? palette.accent : palette.textMuted.opacity(0.45))
                        .frame(width: 44, height: 44)
                }
                .buttonStyle(.plain)
                .disabled(!canSend)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
        }
        .background(palette.surface)
    }

    @ViewBuilder
    private func bottomOverlayButton(proxy: ScrollViewProxy) -> some View {
        if app.hasNewerMessages(for: destination) {
            VStack {
                Spacer()
                HStack {
                    Spacer()
                    Button {
                        cancelJump()
                        app.jumpToPresent(for: destination)
                        scheduleScrollToBottom(proxy: proxy, animated: true, delayMs: 120)
                    } label: {
                        HStack(spacing: 6) {
                            Image(systemName: "arrow.down")
                                .font(.icon(size: 12, weight: .bold))
                            Text(app.l10n.t("Retour au présent", "Jump to latest"))
                                .font(.ui(.caption, .semibold))
                        }
                        .foregroundColor(.white)
                        .padding(.horizontal, 12)
                        .padding(.vertical, 8)
                        .background(palette.accent, in: Capsule())
                    }
                    .buttonStyle(.plain)
                    .padding(.trailing, 14)
                    .padding(.bottom, 12)
                }
            }
        } else {
            ToBottomButton(bottom: bottom) {
                cancelJump()
                withAnimation(.easeOut(duration: 0.2)) {
                    proxy.scrollTo("BOTTOM_ANCHOR", anchor: .bottom)
                }
            }
        }
    }

    private func handleMessagesCountChange(_ count: Int, proxy: ScrollViewProxy) {
        if landPendingJumpIfLoaded(proxy: proxy) { return }
        guard !shouldSuppressBottomSnap else { return }
        if !hasScrolledToInitialBottom && count > 0 {
            hasScrolledToInitialBottom = true
            let currentLastID = messages.last?.id ?? 0
            if currentLastID > lastKnownNewestID { lastKnownNewestID = currentLastID }
            scheduleScrollToBottom(proxy: proxy, animated: false, delayMs: 0)
        }
    }

    @discardableResult
    private func landPendingJumpIfLoaded(proxy: ScrollViewProxy) -> Bool {
        guard let pendingID = pendingJumpMessageID,
              messages.contains(where: { $0.id == pendingID }) else { return false }
        landJump(pendingID, proxy: proxy)
        return true
    }

    private func handleAroundMiss(_ missID: Int64?) {
        if let missID, missID == pendingJumpMessageID {
            pendingJumpMessageID = nil
            isSettlingJump = false
            app.showToast(app.l10n.t("Ce message n'existe plus", "This message no longer exists"))
        }
    }

    private var shouldSuppressBottomSnap: Bool {
        pendingJumpMessageID != nil || isSettlingJump || app.hasNewerMessages(for: destination)
    }

    private func cancelJump() {
        jumpSettleTask?.cancel()
        jumpSettleTask = nil
        pendingJumpMessageID = nil
        isSettlingJump = false
    }

    private func startJump(to targetID: Int64, proxy: ScrollViewProxy) {
        guard targetID > 0 else { return }
        jumpSettleTask?.cancel()
        jumpSettleTask = nil
        hasScrolledToInitialBottom = true
        isSettlingJump = true
        if messages.contains(where: { $0.id == targetID }) {
            landJump(targetID, proxy: proxy)
        } else {
            pendingJumpMessageID = targetID
            app.jumpToMessage(in: destination, messageID: targetID)
        }
    }

    private func landJump(_ targetID: Int64, proxy: ScrollViewProxy) {
        pendingJumpMessageID = nil
        isSettlingJump = true
        highlightedMessageID = targetID
        jumpSettleTask?.cancel()
        highlightClearTask?.cancel()
        proxy.scrollTo(targetID, anchor: .center)
        jumpSettleTask = Task { @MainActor in
            // Re-center after SwiftUI LazyVStack measures variable-height rows and cached images.
            try? await Task.sleep(for: .milliseconds(140))
            if Task.isCancelled { return }
            withAnimation(.easeOut(duration: 0.16)) {
                proxy.scrollTo(targetID, anchor: .center)
            }
            try? await Task.sleep(for: .milliseconds(260))
            if Task.isCancelled { return }
            proxy.scrollTo(targetID, anchor: .center)
            isSettlingJump = false
        }
        highlightClearTask = Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(1800))
            if !Task.isCancelled && highlightedMessageID == targetID {
                withAnimation(.easeOut(duration: 0.25)) {
                    highlightedMessageID = nil
                }
            }
        }
    }

    // MARK: - Message Row

    @ViewBuilder
    private func messageRow(_ item: ChatItem, compact: Bool, proxy: ScrollViewProxy) -> some View {
        let memberObj = isHome ? nil : app.member(for: item.authorID)
        let resolvedAuthor = app.resolveChatAuthor(
            authorID: item.authorID,
            persona: item.persona,
            isHome: isHome,
            dmTargetID: isHome ? targetKey : nil,
            webhook: item.webhook
        )
        let transKey = "\(targetKey):\(item.id)"
        let surfaces = RooftopMessageTextView.chatSurfaces(for: palette, roomBg: channelRoomBg)
        let authorColor: Color = {
            guard effectiveStyleView != .sober, let hex = resolvedAuthor.colorHex, !hex.isEmpty else {
                return palette.textPrimary
            }
            let adapted = RooftopChatStyleEngine.adaptTextColor(hex, isLight: palette.isLight, surfaces: surfaces)
            return Color(hexString: adapted) ?? palette.textPrimary
        }()

        if item.isSystem || item.isCall {
            HStack(spacing: 6) {
                Image(systemName: item.isCall ? "phone.fill" : "info.circle")
                    .font(.icon(.caption2))
                    .foregroundColor(palette.textMuted)
                Text(item.isCall ? AcrossLine.call(missed: item.callMissed, seconds: item.callDurationSec, app.l10n.t) : item.text)
                    .font(.ui(.caption))
                    .foregroundColor(palette.textMuted)
            }
            .frame(maxWidth: .infinity, alignment: .center)
            .padding(.vertical, 4)
        } else if let words = AcrossLine.words(wizz: item.isWizz, sound: item.sound, author: item.authorName, mine: item.authorID == myID,
                                               direct: isHome, french: app.lang == .fr, app.l10n.t) {
            acrossLine(item, words)
        } else {
            let side = self.side(of: item.authorID)
            let top: CGFloat = side != nil ? DmSide.top(compact) : compact ? 1 : 8
            let ground = side.map { palette.onBubble($0) } ?? palette
            HStack(alignment: .top, spacing: side == nil ? 10 : DmSide.gap) {
                if side != .mine { messageFace(item, resolvedAuthor, compact: compact, size: side == nil ? 36 : DmSide.face) }

                VStack(alignment: side == .mine ? .trailing : .leading, spacing: 4) {
                    if side != nil, !compact {
                        BubbleHead(
                            name: item.authorName, named: side == .theirs && item.persona?.handle?.isEmpty == false, nameColor: authorColor,
                            time: Self.timeFormatter.string(from: item.date), edited: item.edited != nil
                        )
                    }
                    VStack(alignment: .leading, spacing: 4) {
                        if let reply = item.reply {
                            Button {
                                if reply.gone == true {
                                    app.showToast(app.l10n.t("Message supprimé", "Deleted message"))
                                } else {
                                    jumpToMessageID = reply.id
                                }
                            } label: {
                                HStack(spacing: 6) {
                                    Image(systemName: "arrowshape.turn.up.left.fill")
                                        .font(.icon(size: 10))
                                        .foregroundColor(palette.textMuted)
                                    Text(reply.gone == true ? app.l10n.t("Message supprimé", "Deleted message") : "\(reply.name): \(reply.text)")
                                        .font(.ui(.caption))
                                        .foregroundColor(palette.textMuted)
                                        .lineLimit(1)
                                }
                            }
                            .buttonStyle(.plain)
                        }

                        if !compact && side == nil {
                            HStack(spacing: 6) {
                                Text(item.authorName)
                                    .font(.ui(.subheadline, .semibold))
                                    .foregroundColor(authorColor)
                                if let m = memberObj {
                                    MemberBadgesRow(
                                        rooftopTeam: m.rooftopTeam == true,
                                        bot: m.bot == true,
                                        early26: m.early26 == true,
                                        o4b: m.o4b == true,
                                        werewolf: m.werewolf == true
                                    )
                                }
                                Text(Self.timeFormatter.string(from: item.date))
                                    .font(.ui(.caption2))
                                    .foregroundColor(palette.textMuted)
                                if item.edited != nil {
                                    Text(app.l10n.editedTag)
                                        .font(.ui(.caption2))
                                        .foregroundColor(palette.textMuted)
                                }
                            }
                        }

                        if item.isEncrypted && item.e2eeUnreadableReason != nil {
                            unreadableEncryptedCard(reason: item.e2eeUnreadableReason ?? "syncing")
                        } else if item.isEncrypted && item.text.isEmpty && item.files.isEmpty && item.embeds.isEmpty {
                            Label(app.l10n.t("Message chiffré de bout en bout", "End-to-end encrypted message"), systemImage: "lock.fill")
                                .font(.ui(.caption))
                                .foregroundColor(palette.textMuted)
                        } else if let gifURL = MessageLinks.gif(in: item.text) {
                            Button {
                                let gif = FileRef(id: gifURL.absoluteString, type: "image/gif", name: gifURL.lastPathComponent)
                                show(ViewerAlbum(files: [ViewerFile(gif, url: gifURL)], start: 0))
                            } label: {
                                AnimatedRemoteImageView(
                                    url: gifURL,
                                    contentMode: .scaleAspectFit,
                                    maxPixelSize: AnimatedImageDecoder.inlineGifMaxPixelSize
                                )
                                    .allowsHitTesting(false)
                                    .frame(width: min(240, DmSide.media), height: 180)
                                    .background(palette.surfaceElevated)
                                    .contentShape(Rectangle())
                                    .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel("GIF")
                        } else if !item.text.isEmpty {
                            Folded(item.text) {
                                RooftopMessageTextView(
                                    raw: item.text,
                                    persona: item.persona,
                                    styleView: effectiveStyleView,
                                    roomBg: channelRoomBg,
                                    fontScale: app.fontScale,
                                    isFrench: app.lang == .fr,
                                    mentionTarget: mentionTarget(in:),
                                    onMention: openMention,
                                    onCopyCode: { code in
                                        UIPasteboard.general.string = code
                                        app.showToast(app.l10n.t("Copié", "Copied"))
                                    }
                                )
                                .environment(\.rooftopPalette, ground)
                            }
                            if let link = MessageLinks.cardURL(in: item.text, encrypted: item.isEncrypted) {
                                LinkCardView(url: link)
                                    .id(link)
                                    .environment(\.rooftopPalette, ground)
                            }
                        }

                        if !item.embeds.isEmpty {
                            VStack(alignment: .leading, spacing: 6) {
                                ForEach(Array(item.embeds.enumerated()), id: \.offset) { _, embed in
                                    WebhookEmbedCardView(embed: embed, webhookColor: item.webhook?.color, serverBase: serverBase, l10n: app.l10n)
                                }
                            }
                            .padding(.top, item.text.isEmpty ? 0 : 2)
                        }

                        if let translated = app.translations[transKey] {
                            VStack(alignment: .leading, spacing: 2) {
                                Label(app.l10n.translate, systemImage: "globe")
                                    .font(.ui(.caption2, .semibold))
                                    .foregroundColor(palette.accentText)
                                Text(translated)
                                    .font(.ui(.subheadline))
                                    .foregroundColor(palette.textSecondary)
                            }
                            .padding(8)
                            .background(ground.accentSoft, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                        }

                        // Attachments (Images, Videos, Files)
                        if !item.files.isEmpty {
                            VStack(alignment: .leading, spacing: 6) {
                                ForEach(item.files) { file in
                                    attachmentView(file, of: item.files)
                                    if file.isImage, let alt = file.alt, !alt.isEmpty, file.spoiler != true || revealedSpoilers.contains(file.id) {
                                        ImageDescription(words: alt)
                                    }
                                }
                            }
                            .environment(\.rooftopPalette, ground)
                            .padding(.top, 2)
                        }

                        if compact && item.edited != nil {
                            Text(app.l10n.editedTag)
                                .font(.ui(.caption2))
                                .foregroundColor(palette.textMuted)
                        }
                    }

                    // Reactions
                    if !item.reactions.isEmpty {
                        ReactionRow(
                            reactions: item.reactions,
                            me: myID,
                            customEmojis: isHome ? [] : app.activeServerEmojis,
                            serverBase: serverBase,
                            onTap: { emoji in
                                UIImpactFeedbackGenerator(style: .light).impactOccurred()
                                var tx = Transaction()
                                tx.disablesAnimations = true
                                withTransaction(tx) {
                                    app.react(in: destination, messageID: item.id, emoji: emoji)
                                }
                            },
                            onAdd: {
                                reactionPickerTarget = item
                            }
                        )
                        .environment(\.rooftopPalette, ground)
                        .padding(.top, 2)
                    }
                }
                .frame(maxWidth: side == nil ? .infinity : nil, alignment: .leading)
                .dmBubble(side, follows: compact)
                if side == .mine {
                    messageFace(item, resolvedAuthor, compact: compact, size: DmSide.face)
                }
            }
            .animation(nil, value: item.reactions)
            .padding(.top, top)
            .padding(.bottom, item.reactions.isEmpty ? (side == nil ? 2 : 0) : 6)
            .padding(.horizontal, highlightedMessageID == item.id ? 4 : 0)
            .background(
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .fill(highlightedMessageID == item.id ? palette.accentSoft : Color.clear)
            )
            .contentShape(Rectangle())
            .contentShape(.contextMenuPreview, RoundedRectangle(cornerRadius: 14, style: .continuous))
            .contextMenu {
                // On the first level, at the top, as in Messages: one touch.
                ReactionPalette { emoji in
                    EmojiCatalog.recordRecent(emoji)
                    let dest = destination
                    let msgID = item.id
                    Task { @MainActor in
                        try? await Task.sleep(for: .milliseconds(180))
                        var tx = Transaction()
                        tx.disablesAnimations = true
                        withTransaction(tx) {
                            app.react(in: dest, messageID: msgID, emoji: emoji)
                        }
                    }
                }
                Button {
                    let target = item
                    Task { @MainActor in
                        try? await Task.sleep(for: .milliseconds(180))
                        reactionPickerTarget = target
                    }
                } label: {
                    Label(app.l10n.moreReactions, systemImage: "face.smiling")
                }
                Button { startReply(to: item) } label: {
                    Label(app.l10n.reply, systemImage: "arrowshape.turn.up.left")
                }
                if !item.text.isEmpty {
                    let isEncryptedItem = item.isEncrypted || {
                        switch destination {
                        case .direct(let targetID, _, _): return app.isDmE2eeEnabled(targetID)
                        case .channel(_, let chID, _): return app.isChannelEncrypted(chID)
                        }
                    }()
                    if app.translateOn {
                        Button {
                            Task { await app.translateMessage(key: transKey, text: item.text, isEncrypted: isEncryptedItem) }
                        } label: {
                            Label(app.translations[transKey] == nil ? app.l10n.translate : app.l10n.showOriginal, systemImage: "globe")
                        }
                    }
                    Button {
                        UIPasteboard.general.string = item.text
                        app.showToast(app.l10n.t("Copié", "Copied"))
                    } label: {
                        Label(app.l10n.copyText, systemImage: "doc.on.doc")
                    }
                    Button { selectingText = SelectableText(text: item.text) } label: {
                        Label(app.l10n.t("Sélectionner le texte", "Select text"), systemImage: "selection.pin.in.out")
                    }
                }
                if canPin {
                    Button {
                        app.pinMessage(in: destination, item: item)
                    } label: {
                        Label(item.pinned ? app.l10n.unpin : app.l10n.pin, systemImage: item.pinned ? "pin.slash" : "pin")
                    }
                }
                if item.authorID == myID {
                    Button {
                        startEdit(item)
                    } label: {
                        Label(app.l10n.edit, systemImage: "pencil")
                    }
                    Button(role: .destructive) {
                        app.deleteMessage(in: destination, id: item.id)
                    } label: {
                        Label(app.l10n.delete, systemImage: "trash")
                    }
                } else {
                    Button(role: .destructive) {
                        reportingItem = item
                    } label: {
                        Label(app.l10n.report, systemImage: "flag")
                    }
                }
            }
        }
    }

    /// A wizz or a sound: written across the conversation, not in it.
    private func acrossLine(_ item: ChatItem, _ words: String) -> some View {
        HStack(spacing: 10) {
            Rectangle().fill(palette.border).frame(minWidth: 12, maxHeight: 1)
            Text("\(words) · \(Self.timeFormatter.string(from: item.date))")
                .font(.ui(.caption))
                .foregroundColor(palette.textMuted)
                .multilineTextAlignment(.center)
                .layoutPriority(1)
            Rectangle().fill(palette.border).frame(minWidth: 12, maxHeight: 1)
        }
        .frame(minHeight: 40)
        .accessibilityElement(children: .combine)
        .contentShape(Rectangle())
        .contextMenu {
            if item.authorID == myID {
                Button(role: .destructive) { app.deleteMessage(in: destination, id: item.id) } label: { Label(app.l10n.delete, systemImage: "trash") }
            } else {
                Button(role: .destructive) { reportingItem = item } label: { Label(app.l10n.report, systemImage: "flag") }
            }
        }
    }

    /// Whose message it is, once for those that follow each other.
    @ViewBuilder
    private func messageFace(_ item: ChatItem, _ author: ResolvedChatAuthor, compact: Bool, size: CGFloat) -> some View {
        if compact {
            Spacer().frame(width: size)
        } else {
            Button {
                if !isHome, let m = app.member(for: item.authorID) {
                    card = PersonCardTarget(m, on: serverBase ?? app.activeServerURL)
                } else if isHome, let who = app.person(for: item.authorID) {
                    card = PersonCardTarget(who)
                }
            } label: {
                RooftopAvatarView(
                    name: item.authorName,
                    avatarID: author.avatarID,
                    serverBase: serverBase,
                    isHome: isHome,
                    colorHex: author.colorHex,
                    size: size,
                    isOfficial: author.isOfficial
                )
            }
            .buttonStyle(.plain)
        }
    }

    @ViewBuilder
    private func unreadableEncryptedCard(reason: String) -> some View {
        let copy: String = {
            switch reason {
            case "pre_join_vault_locked":
                return app.l10n.t(
                    "Message chiffré. Déverrouille ton coffre de clés pour lire l'historique.",
                    "Encrypted message. Unlock your key vault to read history."
                )
            case "waiting_for_peer_invite":
                return app.l10n.t(
                    "Message chiffré en attente d'invitation de session de cet appareil.",
                    "Encrypted message waiting for session sync from another device."
                )
            case "pre_join_no_key":
                return app.l10n.t(
                    "Message chiffré avant que cet appareil rejoigne la session.",
                    "Encrypted message sent before this device joined the session."
                )
            default:
                return app.l10n.t(
                    "Synchronisation des clés de chiffrement en cours…",
                    "Syncing encryption keys…"
                )
            }
        }()
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Image(systemName: reason == "syncing" ? "arrow.triangle.2.circlepath" : "lock.fill")
                    .font(.icon(.caption))
                    .foregroundColor(palette.warning)
                Text(copy)
                    .font(.ui(.caption))
                    .foregroundColor(palette.textSecondary)
            }
            if reason == "pre_join_vault_locked" || app.e2eeVaultState == "locked" {
                Button {
                    app.showE2eeVaultSheet = true
                } label: {
                    Text(app.l10n.t("Déverrouiller le coffre", "Unlock key vault"))
                        .font(.ui(.caption, .semibold))
                        .foregroundColor(.white)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 5)
                        .background(palette.accent, in: Capsule())
                }
                .buttonStyle(.plain)
            }
        }
        .padding(10)
        .background(palette.surfaceElevated, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(palette.border, lineWidth: 1))
    }

    private func isEncrypted(_ file: FileRef) -> Bool { file.encrypted == true || app.e2eeAttachmentDescriptor(for: file.id) != nil }

    /// Any file of a message, seen large; an image or a video with the others of its message.
    private func open(_ file: FileRef, of message: [FileRef]) {
        show(ViewerAlbum(opening: file, of: message, revealed: revealedSpoilers) { one in
            ViewerFile(one,
                       url: RooftopConfig.fileURL(fileID: one.id, serverBase: serverBase, isHome: isHome),
                       poster: one.poster.flatMap { RooftopConfig.fileURL(fileID: $0, serverBase: serverBase, isHome: isHome) },
                       encrypted: isEncrypted(one))
        })
    }
    /// The viewer comes in by itself, in place of the system's slide.
    private func show(_ album: ViewerAlbum) {
        var plain = Transaction()
        plain.disablesAnimations = true
        withTransaction(plain) { viewing = album }
    }

    @ViewBuilder
    private func attachmentView(_ file: FileRef, of message: [FileRef]) -> some View {
        if isEncrypted(file) {
            EncryptedAttachmentView(
                file: file,
                serverBase: serverBase,
                isHome: isHome,
                isHiddenSpoiler: file.spoiler == true && !revealedSpoilers.contains(file.id),
                onReveal: { revealedSpoilers.insert(file.id) },
                onOpen: { open(file, of: message) }
            )
        } else {
        let url = RooftopConfig.fileURL(fileID: file.id, serverBase: serverBase, isHome: isHome)
        if file.isImage, let url {
            let isHiddenSpoiler = file.spoiler == true && !revealedSpoilers.contains(file.id)
            let isAnimated = file.type == "image/gif" || file.type == "image/webp"
            let mediaSize = ChatMediaSizing.fittedSize(width: file.width, height: file.height, maxWidth: DmSide.media, maxHeight: 280)
            Button {
                if isHiddenSpoiler {
                    revealedSpoilers.insert(file.id)
                } else {
                    open(file, of: message)
                }
            } label: {
                ZStack {
                    if isAnimated {
                        // Drawn by a view of the system, which would keep the touch for itself.
                        AnimatedRemoteImageView(
                            url: url,
                            contentMode: .scaleAspectFit,
                            maxPixelSize: AnimatedImageDecoder.inlineGifMaxPixelSize,
                            targetPointSize: mediaSize
                        ).allowsHitTesting(false)
                    } else {
                        CachedAsyncImage(url: url, maxPixelSize: RooftopImageDecoder.inlineChatMaxPixelSize) { img in
                            img.resizable().scaledToFit()
                        } placeholder: {
                            MediaSkeletonPlaceholder(cornerRadius: 12)
                        }
                    }
                    if isHiddenSpoiler {
                        SpoilerCover()
                    }
                }
                .frame(width: mediaSize.width, height: mediaSize.height)
                .background(palette.surfaceElevated)
                .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                // A tall picture is cut to this frame: what is hidden of it takes no touch meant for its neighbour.
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(file.alt.flatMap { $0.isEmpty ? nil : $0 } ?? file.name ?? app.l10n.t("Image", "Image"))
        } else if file.isAudio, let url {
            InlineAudioPlayerView(url: url, title: file.name ?? "Audio", size: file.size)
        } else if file.isVideo {
            Button {
                open(file, of: message)
            } label: {
                ZStack {
                    if let posterID = file.poster, let posterURL = RooftopConfig.fileURL(fileID: posterID, serverBase: serverBase, isHome: isHome) {
                        CachedAsyncImage(url: posterURL, maxPixelSize: RooftopImageDecoder.inlineChatMaxPixelSize) { img in
                            img.resizable().scaledToFill()
                        } placeholder: {
                            Color.black
                        }
                    } else {
                        Color.black
                    }
                    Image(systemName: "play.circle.fill")
                        .font(.icon(size: 46))
                        .foregroundColor(.white.opacity(0.92))
                        .shadow(radius: 8)
                }
                .frame(width: min(240, DmSide.media), height: 150)
                .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(file.name ?? "Video")
        } else {
            Button { open(file, of: message) } label: {
                HStack(spacing: 10) {
                    Image(systemName: "doc.fill")
                        .foregroundColor(palette.accent)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(file.name ?? "Attachment")
                            .font(.ui(.subheadline, .medium))
                            .foregroundColor(palette.textPrimary)
                            .lineLimit(1)
                        if let size = file.size, size > 0 {
                            Text(ByteCountFormatter.string(fromByteCount: size, countStyle: .file))
                                .font(.ui(.caption2))
                                .foregroundColor(palette.textMuted)
                        }
                    }
                    Spacer()
                    Image(systemName: "chevron.right")
                        .foregroundColor(palette.textSecondary)
                }
                .padding(10)
                .background(isGroupOrRoom ? palette.surfaceElevated : palette.surfaceHighlight, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            }
            .buttonStyle(.plain)
        }
        }
    }

    // MARK: - Actions & Auxiliary Sheets

    private func startReply(to item: ChatItem) {
        if editingItem != nil {
            editingItem = nil
            draft = app.draft(for: destination)
        }
        replyTo = item
        composerFocused = true
    }

    private func startEdit(_ item: ChatItem) {
        replyTo = nil
        editingItem = item
        draft = item.text
        composerFocused = true
    }

    private func submitDraft(proxy: ScrollViewProxy) {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        // Too long to go: the counter says so, and the field keeps every word.
        guard !MessageLength.isOver(text) else {
            app.showToast(MessageLength.refusal(app.l10n))
            return
        }
        guard !text.isEmpty || (editingItem == nil && outgoing.hasReady) else { return }
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        let wasEditing = editingItem != nil
        if let editing = editingItem {
            app.editMessage(in: destination, id: editing.id, newText: text)
            editingItem = nil
            draft = app.draft(for: destination)
        } else {
            app.send(
                to: destination,
                text: text,
                media: outgoing.take(),
                replyTo: replyTo?.id,
                replyAuthor: replyTo?.authorName,
                replyPreview: replyTo?.text
            )
            replyTo = nil
            draft = ""
            app.clearDraft(for: destination)
        }
        if ChatScrollLogic.shouldScrollOnSubmit(isEditing: wasEditing) {
            scheduleScrollToBottom(proxy: proxy, animated: true, delayMs: 60)
        }
    }

    private struct PickedVideoFile: Transferable {
        let url: URL
        static var transferRepresentation: some TransferRepresentation {
            FileRepresentation(contentType: .movie) { movie in
                SentTransferredFile(movie.url)
            } importing: { received in
                let ext = received.file.pathExtension.isEmpty ? "mp4" : received.file.pathExtension
                let dest = FileManager.default.temporaryDirectory
                    .appendingPathComponent("rooftop-pick-\(UUID().uuidString).\(ext)")
                try FileManager.default.copyItem(at: received.file, to: dest)
                return Self(url: dest)
            }
        }
    }

    /// Extract EXIF IFD0 Orientation (1..8) from a JPEG APP1 payload (after the 2-byte length).
    private static func readExifOrientation(_ data: Data, start: Int, count: Int) -> UInt8? {
        guard count >= 14 else { return nil }
        guard data[start] == 0x45, data[start + 1] == 0x78, data[start + 2] == 0x69,
              data[start + 3] == 0x66, data[start + 4] == 0x00, data[start + 5] == 0x00 else { return nil }
        let tiff = start + 6
        let tiffLen = count - 6
        guard tiffLen >= 8 else { return nil }
        let little: Bool
        if data[tiff] == 0x49 && data[tiff + 1] == 0x49 {
            little = true
        } else if data[tiff] == 0x4D && data[tiff + 1] == 0x4D {
            little = false
        } else {
            return nil
        }
        func u16(_ off: Int) -> UInt16 {
            let a = UInt16(data[tiff + off])
            let b = UInt16(data[tiff + off + 1])
            return little ? (a | (b << 8)) : ((a << 8) | b)
        }
        func u32(_ off: Int) -> UInt32 {
            let a = UInt32(data[tiff + off])
            let b = UInt32(data[tiff + off + 1])
            let c = UInt32(data[tiff + off + 2])
            let d = UInt32(data[tiff + off + 3])
            return little ? (a | (b << 8) | (c << 16) | (d << 24)) : ((a << 24) | (b << 16) | (c << 8) | d)
        }
        guard u16(2) == 0x002A else { return nil }
        let ifd0 = Int(u32(4))
        guard ifd0 >= 8, ifd0 + 2 <= tiffLen else { return nil }
        let entries = Int(u16(ifd0))
        for idx in 0..<entries {
            let entry = ifd0 + 2 + idx * 12
            guard entry + 12 <= tiffLen else { break }
            if u16(entry) == 0x0112 {
                if u16(entry + 2) == 3 && u32(entry + 4) >= 1 {
                    let val = u16(entry + 8)
                    return (1...8).contains(val) ? UInt8(val) : nil
                }
                return nil
            }
        }
        return nil
    }

    /// Minimal 36-byte orientation-only EXIF APP1 (zero GPS, device, date, or thumbnail).
    private static func orientationApp1(_ orientation: UInt8) -> [UInt8] {
        [
            0xFF, 0xE1, 0x00, 0x22,
            0x45, 0x78, 0x69, 0x66, 0x00, 0x00,
            0x4D, 0x4D, 0x00, 0x2A, 0x00, 0x00, 0x00, 0x08,
            0x00, 0x01,
            0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, orientation, 0x00, 0x00,
            0x00, 0x00, 0x00, 0x00,
        ]
    }

    /// Losslessly strips EXIF/GPS/XMP/IPTC/comment segments from JPEG and PNG uploads before leaving iOS,
    /// preserving ICC_PROFILE and non-default JPEG orientation (re-emitted as a 36-byte orientation-only APP1).
    internal static func stripImageMetadata(_ data: Data, isPNG: Bool) -> Data {
        if !isPNG, data.count >= 4, data[0] == 0xFF, data[1] == 0xD8 {
            var segments: [Data] = []
            var orientation: UInt8?
            var strippedAny = false
            var i = 2
            while i + 1 < data.count {
                if data[i] != 0xFF { return data }
                while i < data.count && data[i] == 0xFF { i += 1 }
                guard i < data.count else { return data }
                let marker = data[i]
                i += 1
                if marker == 0x01 || (0xD0...0xD9).contains(marker) {
                    segments.append(Data([0xFF, marker]))
                    if marker == 0xD9 { break }
                    continue
                }
                if marker == 0xDA {
                    guard strippedAny else { return data }
                    var out = Data(capacity: data.count)
                    out.append(contentsOf: [0xFF, 0xD8])
                    if let o = orientation, (2...8).contains(o) {
                        out.append(contentsOf: orientationApp1(o))
                    }
                    for seg in segments { out.append(seg) }
                    out.append(contentsOf: [0xFF, marker])
                    out.append(data[i..<data.count])
                    return out
                }
                guard i + 1 < data.count else { return data }
                let segLen = (Int(data[i]) << 8) | Int(data[i + 1])
                guard segLen >= 2, i + segLen <= data.count else { return data }
                let payloadStart = i + 2
                let payloadCount = segLen - 2
                let segEnd = i + segLen
                if marker == 0xE1 {
                    if orientation == nil {
                        orientation = readExifOrientation(data, start: payloadStart, count: payloadCount)
                    }
                    strippedAny = true
                } else if marker == 0xE2 {
                    let isIcc = payloadCount >= 12
                        && String(bytes: data[payloadStart..<(payloadStart + 12)], encoding: .ascii) == "ICC_PROFILE\0"
                    if isIcc {
                        var seg = Data([0xFF, marker])
                        seg.append(data[i..<segEnd])
                        segments.append(seg)
                    } else {
                        strippedAny = true
                    }
                } else if marker == 0xE0 || marker == 0xEE {
                    var seg = Data([0xFF, marker])
                    seg.append(data[i..<segEnd])
                    segments.append(seg)
                } else if (0xE3...0xEF).contains(marker) || marker == 0xFE {
                    strippedAny = true
                } else {
                    var seg = Data([0xFF, marker])
                    seg.append(data[i..<segEnd])
                    segments.append(seg)
                }
                i = segEnd
            }
            guard strippedAny else { return data }
            var out = Data(capacity: data.count)
            out.append(contentsOf: [0xFF, 0xD8])
            if let o = orientation, (2...8).contains(o) {
                out.append(contentsOf: orientationApp1(o))
            }
            for seg in segments { out.append(seg) }
            return out
        }
        if isPNG, data.count >= 8, data[0] == 0x89, data[1] == 0x50, data[2] == 0x4E, data[3] == 0x47 {
            let safeAncillary: Set<String> = [
                "tRNS", "gAMA", "cHRM", "sRGB", "iCCP", "pHYs", "bKGD", "sBIT", "hIST",
                "acTL", "fcTL", "fdAT",
            ]
            var out = Data(capacity: data.count)
            out.append(data[0..<8])
            var strippedAny = false
            var i = 8
            while i + 12 <= data.count {
                let len = (Int(data[i]) << 24) | (Int(data[i + 1]) << 16) | (Int(data[i + 2]) << 8) | Int(data[i + 3])
                guard len >= 0, i + 12 + len <= data.count else { return data }
                let type = String(bytes: data[(i + 4)..<(i + 8)], encoding: .ascii) ?? ""
                let total = 12 + len
                let isCritical = (data[i + 4] & 0x20) == 0
                if isCritical || safeAncillary.contains(type) {
                    out.append(data[i..<(i + total)])
                } else {
                    strippedAny = true
                }
                i += total
                if type == "IEND" { break }
            }
            return strippedAny ? out : data
        }
        return data
    }

    private func attach(name: String, symbol: String, hd: Bool = false, prepare: @escaping OutgoingFiles.Prepare) {
        guard outgoing.room > 0 else {
            app.showToast(app.l10n.t("10 fichiers maximum par message", "Up to 10 files per message"))
            return
        }
        outgoing.add(name: name, symbol: symbol, hd: hd, prepare: prepare)
    }

    private static func keep(_ data: Data, name: String, mime: String, width: Int = 0, height: Int = 0) throws -> OutgoingFiles.Prepared {
        .init(file: try .init(data), name: name, mime: mime, width: width, height: height)
    }

    private func openCamera() {
        guard UIImagePickerController.isSourceTypeAvailable(.camera) else {
            app.showToast(app.l10n.t("Appareil photo indisponible", "Camera unavailable"))
            return
        }
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized:
            showCameraCapture = true
        case .notDetermined:
            AVCaptureDevice.requestAccess(for: .video) { granted in
                Task { @MainActor in
                    if granted {
                        showCameraCapture = true
                    } else {
                        app.showToast(app.l10n.t("Autorise l'accès à l'appareil photo dans Réglages", "Allow camera access in Settings"))
                    }
                }
            }
        default:
            app.showToast(app.l10n.t("Autorise l'accès à l'appareil photo dans Réglages", "Allow camera access in Settings"))
        }
    }

    private func attachCapturedPhoto(_ image: UIImage) {
        let base = "ios-camera-\(Int(Date().timeIntervalSince1970))"
        attach(name: "\(base).jpg", symbol: "photo") { _ in
            try CameraPhotoNormalizer.prepare(image, base: base)
        }
    }

    private func attachCapturedVideo(_ videoURL: URL) {
        let base = "ios-video-\(Int(Date().timeIntervalSince1970))"
        let ext = videoURL.pathExtension.isEmpty ? "mov" : videoURL.pathExtension.lowercased()
        let mime = UTType(filenameExtension: ext)?.preferredMIMEType ?? "video/quicktime"
        attach(name: "\(base).\(ext)", symbol: "film") { [app] progress in
            let ready = try await app.sendableFile(videoURL, name: "\(base).\(ext)", mimeType: mime, progress: progress)
            return OutgoingFiles.Prepared(file: ready.kept, name: ready.name, mime: ready.mimeType)
        }
    }

    #if DEBUG
    /// What a finger would do here, for the photos of a simulator, which has none.
    private func debugInside() async {
        guard let route = ProcessInfo.processInfo.environment["ROOFTOP_DEBUG_ROUTE"] else { return }
        switch route.prefix(while: { $0 != ":" }) {
        case "info", "leave": showInfo = true
        case "alt":
            if let picture = RooftopAssets.uiImage(named: "avatar-3") {
                attach(name: "chat.jpg", symbol: "photo") { _ in
                    try Self.keep(picture.jpegData(compressionQuality: 0.9) ?? Data(), name: "chat.jpg", mime: "image/jpeg", width: Int(picture.size.width), height: Int(picture.size.height))
                }
            }
        default: break
        }
    }
    #endif

    internal static func encodePastedUIImage(_ image: UIImage, base: String) -> (data: Data, name: String, mime: String, width: Int, height: Int)? {
        // Normalize non-.up UIImageOrientation before encoding (pngData strips orientation!).
        let upright: UIImage
        if image.imageOrientation != .up {
            let format = UIGraphicsImageRendererFormat()
            format.scale = image.scale
            format.opaque = false
            upright = UIGraphicsImageRenderer(size: image.size, format: format).image { _ in
                image.draw(in: CGRect(origin: .zero, size: image.size))
            }
        } else {
            upright = image
        }
        let hasAlpha = upright.cgImage.map { cgImageHasMeaningfulAlpha($0) } ?? false
        let raw: Data?
        if hasAlpha {
            raw = upright.pngData() ?? upright.jpegData(compressionQuality: 0.85)
        } else {
            // Skip slow/heavy pngData() for opaque pasted photos.
            raw = upright.jpegData(compressionQuality: 0.90) ?? upright.pngData()
        }
        guard let raw else { return nil }
        return prepareImageForUpload(raw, base: base)
    }

    private func attachPasted(_ images: [UIImage]) {
        let stamp = Int(Date().timeIntervalSince1970)
        for (idx, image) in images.enumerated() {
            let base = images.count > 1 ? "\(AppModel.namelessPicture)paste-\(stamp)-\(idx + 1)" : "\(AppModel.namelessPicture)paste-\(stamp)"
            attach(name: "\(base).jpg", symbol: "photo") { [app] _ in
                guard let prepared = Self.encodePastedUIImage(image, base: base) else {
                    throw RooftopAPIError.serverError(app.l10n.t("Impossible de charger la photo", "Could not load photo"))
                }
                return try Self.keep(prepared.data, name: prepared.name, mime: prepared.mime, width: prepared.width, height: prepared.height)
            }
        }
    }

    private func attachPhotos(_ items: [PhotosPickerItem], hd: Bool = false) {
        let stamp = Int(Date().timeIntervalSince1970)
        for (index, item) in items.enumerated() {
            let base = items.count > 1 ? "\(AppModel.namelessPicture)\(stamp)-\(index + 1)" : "\(AppModel.namelessPicture)\(stamp)"
            if item.supportedContentTypes.contains(where: { $0.conforms(to: .movie) }) {
                attach(name: base + ".mp4", symbol: "film") { [app] progress in
                    // Videos in PhotosPicker MUST load via FileRepresentation(.movie); Data.self returns nil on iOS.
                    guard let movie = try? await item.loadTransferable(type: PickedVideoFile.self) else {
                        throw RooftopAPIError.serverError(app.l10n.t("Impossible de charger la vidéo", "Could not load video"))
                    }
                    defer { try? FileManager.default.removeItem(at: movie.url) }
                    let ext = movie.url.pathExtension.lowercased()
                    let mime = UTType(filenameExtension: ext)?.preferredMIMEType ?? "video/mp4"
                    let ready = try await app.sendableFile(movie.url, name: "\(base).\(ext)", mimeType: mime, progress: progress)
                    return OutgoingFiles.Prepared(file: ready.kept, name: ready.name, mime: ready.mimeType)
                }
            } else {
                attach(name: base + ".jpg", symbol: "photo", hd: hd) { [app] _ in
                    guard let raw = try? await item.loadTransferable(type: Data.self), !raw.isEmpty else {
                        throw RooftopAPIError.serverError(app.l10n.t("Impossible de charger la photo", "Could not load photo"))
                    }
                    return try Self.photo(raw, base: base, hd: hd)
                }
            }
        }
    }

    internal static let smartUploadMaxDimension = 2560
    private static let smartUploadMaxExtremePixels = Double(smartUploadMaxDimension * smartUploadMaxDimension)
    private static let smartUploadMaxExtremeEdge = 8192
    internal static let smartUploadThresholdBytes = 600_000

    /// Aspect-safe target dimensions matching Desktop/Web/Android (protects ultra-tall screenshots).
    internal static func computeSmartTargetDims(width: Int, height: Int) -> (width: Int, height: Int) {
        guard width > 0, height > 0 else { return (width, height) }
        let long = max(width, height)
        let short = min(width, height)
        guard long > smartUploadMaxDimension else { return (width, height) }
        let ratio = Double(long) / Double(short)
        let scale: Double
        if ratio > 3.0 {
            let areaScale = sqrt(smartUploadMaxExtremePixels / Double(width * height))
            let edgeScale = Double(smartUploadMaxExtremeEdge) / Double(long)
            scale = min(areaScale, edgeScale, 1.0)
        } else {
            scale = Double(smartUploadMaxDimension) / Double(long)
        }
        guard scale < 0.999 else { return (width, height) }
        return (max(1, Int((Double(width) * scale).rounded())), max(1, Int((Double(height) * scale).rounded())))
    }

    /// Losslessly strip EXIF and XMP metadata chunks from WebP payloads (both static and animated),
    /// clearing the VP8X metadata flag bits (`0x0C`) and updating the RIFF container length.
    internal static func stripWebPMetadata(_ data: Data) -> Data {
        guard data.count >= 12,
              data[0] == 0x52, data[1] == 0x49, data[2] == 0x46, data[3] == 0x46,
              data[8] == 0x57, data[9] == 0x45, data[10] == 0x42, data[11] == 0x50 else {
            return data
        }
        var body = Data(capacity: data.count - 12)
        var pos = 12
        var strippedAny = false
        while pos + 8 <= data.count {
            let c0 = data[pos], c1 = data[pos + 1], c2 = data[pos + 2], c3 = data[pos + 3]
            let size = Int(data[pos + 4]) | (Int(data[pos + 5]) << 8) | (Int(data[pos + 6]) << 16) | (Int(data[pos + 7]) << 24)
            guard size >= 0 else { return data }
            let end = pos + 8 + size + (size & 1)
            guard end <= data.count else { return data }
            let isExif = c0 == 0x45 && c1 == 0x58 && c2 == 0x49 && c3 == 0x46
            let isXmp = c0 == 0x58 && c1 == 0x4D && c2 == 0x50 && c3 == 0x20
            let isVp8x = c0 == 0x56 && c1 == 0x50 && c2 == 0x38 && c3 == 0x58
            if isExif || isXmp {
                strippedAny = true
            } else if isVp8x && size >= 10 {
                let startIdx = body.count
                body.append(data[pos..<end])
                if (body[startIdx + 8] & 0x0C) != 0 {
                    body[startIdx + 8] &= ~0x0C
                    strippedAny = true
                }
            } else {
                body.append(data[pos..<end])
            }
            pos = end
        }
        guard strippedAny else { return data }
        var out = Data(capacity: 12 + body.count)
        out.append(contentsOf: [0x52, 0x49, 0x46, 0x46])
        let riffLen = UInt32(4 + body.count)
        out.append(UInt8(riffLen & 0xFF))
        out.append(UInt8((riffLen >> 8) & 0xFF))
        out.append(UInt8((riffLen >> 16) & 0xFF))
        out.append(UInt8((riffLen >> 24) & 0xFF))
        out.append(contentsOf: [0x57, 0x45, 0x42, 0x50])
        out.append(body)
        return out
    }

    internal static func isAnimatedWebP(_ data: Data) -> Bool {
        guard data.count >= 12,
              data[0] == 0x52, data[1] == 0x49, data[2] == 0x46, data[3] == 0x46,
              data[8] == 0x57, data[9] == 0x45, data[10] == 0x42, data[11] == 0x50 else {
            return false
        }
        var pos = 12
        while pos + 8 <= data.count {
            let c0 = data[pos], c1 = data[pos + 1], c2 = data[pos + 2], c3 = data[pos + 3]
            let size = Int(data[pos + 4]) | (Int(data[pos + 5]) << 8) | (Int(data[pos + 6]) << 16) | (Int(data[pos + 7]) << 24)
            let end = pos + 8 + size + (size & 1)
            guard size >= 0, end <= data.count else { break }
            if c0 == 0x41 && c1 == 0x4E && ((c2 == 0x49 && c3 == 0x4D) || (c2 == 0x4D && c3 == 0x46)) {
                return true
            }
            if c0 == 0x56 && c1 == 0x50 && c2 == 0x38 && c3 == 0x58 && size >= 1 && (data[pos + 8] & 0x02) != 0 {
                return true
            }
            pos = end
        }
        return false
    }

    internal static func isAnimatedPNG(_ data: Data) -> Bool {
        guard data.count >= 8,
              data[0] == 0x89, data[1] == 0x50, data[2] == 0x4E, data[3] == 0x47 else {
            return false
        }
        var pos = 8
        while pos + 12 <= data.count {
            let len = (Int(data[pos]) << 24) | (Int(data[pos + 1]) << 16) | (Int(data[pos + 2]) << 8) | Int(data[pos + 3])
            let end = pos + 12 + len
            guard len >= 0, end <= data.count else { break }
            let c0 = data[pos + 4], c1 = data[pos + 5], c2 = data[pos + 6], c3 = data[pos + 7]
            if c0 == 0x61 && c1 == 0x63 && c2 == 0x54 && c3 == 0x4C { return true }
            if (c0 == 0x49 && c1 == 0x44 && c2 == 0x41 && c3 == 0x54)
                || (c0 == 0x49 && c1 == 0x45 && c2 == 0x4E && c3 == 0x44) {
                break
            }
            pos = end
        }
        return false
    }

    private static func imageHeaderSize(_ data: Data) -> (width: Int, height: Int)? {
        guard let src = CGImageSourceCreateWithData(data as CFData, nil),
              let props = CGImageSourceCopyPropertiesAtIndex(src, 0, nil) as? [CFString: Any],
              let w = props[kCGImagePropertyPixelWidth] as? Int,
              let h = props[kCGImagePropertyPixelHeight] as? Int,
              w > 0, h > 0 else {
            return nil
        }
        let orient = (props[kCGImagePropertyOrientation] as? Int) ?? 1
        return (5...8).contains(orient) ? (h, w) : (w, h)
    }

    internal static func cgImageHasMeaningfulAlpha(_ cgImage: CGImage) -> Bool {
        switch cgImage.alphaInfo {
        case .none, .noneSkipFirst, .noneSkipLast:
            return false
        default:
            break
        }
        let w = cgImage.width
        let h = cgImage.height
        guard w > 0, h > 0 else { return false }
        let bytesPerRow = w * 4
        // Start zero-filled (transparent) inside withUnsafeMutableBytes so transparent pixels never
        // inherit 255 from pre-filled memory and the raw pointer stays strictly scoped.
        var rgba = [UInt8](repeating: 0, count: bytesPerRow * h)
        let drawn: Bool = rgba.withUnsafeMutableBytes { buf in
            guard let base = buf.baseAddress,
                  let ctx = CGContext(
                      data: base,
                      width: w,
                      height: h,
                      bitsPerComponent: 8,
                      bytesPerRow: bytesPerRow,
                      space: CGColorSpaceCreateDeviceRGB(),
                      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
                  ) else {
                return false
            }
            ctx.clear(CGRect(x: 0, y: 0, width: w, height: h))
            ctx.draw(cgImage, in: CGRect(x: 0, y: 0, width: w, height: h))
            return true
        }
        guard drawn else { return true }
        var i = 3
        while i < rgba.count {
            if rgba[i] < 250 { return true }
            i += 4
        }
        return false
    }

    /// Smart upload image preparation matching Desktop/Web/Android:
    /// - Animated GIF, animated WebP (metadata stripped), and APNG keep their animation untouched.
    /// - Static images within target dimensions and `<= 600,000 B` keep their metadata-stripped bytes.
    /// - Static images exceeding target dimensions or `600,000 B` (or HEIC/phone-only formats) are
    ///   downscaled upright via memory-safe ImageIO thumbnailing and encoded as JPEG 0.85 (opaque)
    ///   or PNG (transparent), never bloating unresized uploads.
    internal static func prepareImageForUpload(_ raw: Data, base: String) -> (data: Data, name: String, mime: String, width: Int, height: Int) {
        let isGif = raw.starts(with: [0x47, 0x49, 0x46, 0x38])
        let isPng = raw.starts(with: [0x89, 0x50, 0x4E, 0x47])
        let isJpeg = raw.starts(with: [0xFF, 0xD8])
        let isWebp = raw.count >= 12
            && raw[0] == 0x52 && raw[1] == 0x49 && raw[2] == 0x46 && raw[3] == 0x46
            && raw[8] == 0x57 && raw[9] == 0x45 && raw[10] == 0x42 && raw[11] == 0x50

        if isGif {
            let dims = imageHeaderSize(raw) ?? (0, 0)
            return (raw, "\(base).gif", "image/gif", dims.width, dims.height)
        }
        if isWebp && isAnimatedWebP(raw) {
            let cleanWebp = stripWebPMetadata(raw)
            let dims = imageHeaderSize(cleanWebp) ?? (0, 0)
            return (cleanWebp, "\(base).webp", "image/webp", dims.width, dims.height)
        }
        if isPng && isAnimatedPNG(raw) {
            let clean = stripImageMetadata(raw, isPNG: true)
            let dims = imageHeaderSize(clean) ?? (0, 0)
            return (clean, "\(base).png", "image/png", dims.width, dims.height)
        }

        let clean: Data
        let origExt: String?
        let origMime: String?
        if isPng {
            clean = stripImageMetadata(raw, isPNG: true)
            origExt = "png"
            origMime = "image/png"
        } else if isJpeg {
            clean = stripImageMetadata(raw, isPNG: false)
            origExt = "jpg"
            origMime = "image/jpeg"
        } else if isWebp {
            clean = stripWebPMetadata(raw)
            origExt = "webp"
            origMime = "image/webp"
        } else {
            clean = raw
            origExt = nil
            origMime = nil
        }

        let dims = imageHeaderSize(clean)
        let targetDims = dims.map { computeSmartTargetDims(width: $0.width, height: $0.height) }
        let needsResize = dims != nil && targetDims != nil && (targetDims!.width != dims!.width || targetDims!.height != dims!.height)
        let heavy = clean.count > smartUploadThresholdBytes

        if let ext = origExt, let mime = origMime, !needsResize && !heavy {
            return (clean, "\(base).\(ext)", mime, dims?.width ?? 0, dims?.height ?? 0)
        }

        if let src = CGImageSourceCreateWithData(clean as CFData, nil) {
            let longest = dims.map { max($0.width, $0.height) } ?? 0
            let targetMax: Int
            if let td = targetDims {
                targetMax = max(td.width, td.height)
            } else {
                targetMax = max(longest, smartUploadMaxDimension)
            }
            let thumbOpts: [CFString: Any] = [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceShouldCacheImmediately: true,
                kCGImageSourceThumbnailMaxPixelSize: targetMax,
            ]
            if let cg = CGImageSourceCreateThumbnailAtIndex(src, 0, thumbOpts as CFDictionary) {
                let upright = UIImage(cgImage: cg)
                let outW = cg.width
                let outH = cg.height
                let hasAlpha = !isJpeg && cgImageHasMeaningfulAlpha(cg)
                if hasAlpha, let png = upright.pngData() {
                    if !needsResize, let ext = origExt, let mime = origMime, png.count >= clean.count {
                        return (clean, "\(base).\(ext)", mime, dims?.width ?? outW, dims?.height ?? outH)
                    }
                    return (png, "\(base).png", "image/png", outW, outH)
                }
                if let jpeg = upright.jpegData(compressionQuality: 0.85) {
                    let stripped = stripImageMetadata(jpeg, isPNG: false)
                    if !needsResize, let ext = origExt, let mime = origMime, stripped.count >= clean.count {
                        return (clean, "\(base).\(ext)", mime, dims?.width ?? outW, dims?.height ?? outH)
                    }
                    return (stripped, "\(base).jpg", "image/jpeg", outW, outH)
                }
            }
        }

        if let ext = origExt, let mime = origMime {
            return (clean, "\(base).\(ext)", mime, dims?.width ?? 0, dims?.height ?? 0)
        }
        if let fallback = UIImage(data: raw), let jpeg = fallback.jpegData(compressionQuality: 0.85) {
            let stripped = stripImageMetadata(jpeg, isPNG: false)
            return (stripped, "\(base).jpg", "image/jpeg", Int(fallback.size.width * fallback.scale), Int(fallback.size.height * fallback.scale))
        }
        return (raw, "\(base).jpg", "image/jpeg", 0, 0)
    }

    /// A picked photo as it leaves: metadata-stripped and smartly bounded in size/dimensions, with an optional
    /// upright metadata-stripped HD/Original copy on disk when compression reduced its size.
    private static func photo(_ raw: Data, base: String, hd: Bool = false) throws -> OutgoingFiles.Prepared {
        let prepared = prepareImageForUpload(raw, base: base)
        var origFile: OutgoingFiles.Kept? = nil
        var origName: String? = nil
        var origMime: String? = nil
        // Keep an upright, EXIF/GPS-stripped HD copy (up to 16 MiB, preserving PNG alpha) when smart compression shrank the photo.
        if raw.count > prepared.data.count + 32_768 && raw.count <= 16 * 1024 * 1024,
           let ui = UIImage(data: raw) {
            let upright = CameraPhotoNormalizer.upright(ui)
            let hasAlpha = upright.cgImage.map { cgImageHasMeaningfulAlpha($0) } ?? false
            if hasAlpha {
                if let hdPng = upright.pngData() {
                    let cleanHD = stripImageMetadata(hdPng, isPNG: true)
                    if cleanHD.count > prepared.data.count && cleanHD.count <= 16 * 1024 * 1024 {
                        origFile = try? OutgoingFiles.Kept(cleanHD)
                        origName = "\(base).png"
                        origMime = "image/png"
                    }
                }
            } else if let hdJpeg = upright.jpegData(compressionQuality: 0.96) {
                let cleanHD = stripImageMetadata(hdJpeg, isPNG: false)
                if cleanHD.count > prepared.data.count {
                    origFile = try? OutgoingFiles.Kept(cleanHD)
                    origName = "\(base).jpg"
                    origMime = "image/jpeg"
                }
            }
        }
        return OutgoingFiles.Prepared(
            file: try OutgoingFiles.Kept(prepared.data),
            name: prepared.name,
            mime: prepared.mime,
            width: prepared.width,
            height: prepared.height,
            origFile: origFile,
            origName: origName,
            origMime: origMime,
            hd: hd && origFile != nil
        )
    }

    private func attachFile(_ url: URL) {
        let mime = UTType(filenameExtension: url.pathExtension.lowercased())?.preferredMIMEType ?? "application/octet-stream"
        let isCompressibleImage = mime.hasPrefix("image/") && mime != "image/svg+xml" && mime != "image/gif"
        let isVideo = mime.hasPrefix("video/")
        let symbol = mime.hasPrefix("image/") ? "photo" : isVideo ? "film" : mime.hasPrefix("audio/") ? "waveform" : "doc"
        let secured = url.startAccessingSecurityScopedResource()
        let size = Int64((try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0)
        if secured { url.stopAccessingSecurityScopedResource() }
        let limit = mime.hasPrefix("image/")
            ? min(app.activeUploadLimitBytes, Int64(RooftopConfig.uploadStandardMaxBytes))
            : app.activeUploadLimitBytes
        if size > limit, !isVideo, !(isCompressibleImage && size <= 64 * 1024 * 1024) {
            let maxMb = max(1, Int(limit / (1024 * 1024)))
            app.showToast(app.l10n.t("Fichier trop lourd (max \(maxMb) Mo)", "File too large (max \(maxMb) MB)"))
            return
        }
        attach(name: url.lastPathComponent, symbol: symbol) { [app] progress in
            let secured = url.startAccessingSecurityScopedResource()
            defer { if secured { url.stopAccessingSecurityScopedResource() } }
            if isCompressibleImage {
                let raw = try Data(contentsOf: url)
                let stem = url.deletingPathExtension().lastPathComponent
                return try Self.photo(raw, base: stem.isEmpty ? "image" : stem)
            }
            let ready = try await app.sendableFile(url, name: url.lastPathComponent, mimeType: mime, progress: progress)
            return OutgoingFiles.Prepared(file: ready.kept, name: ready.name, mime: ready.mimeType)
        }
    }

    private var pinnedMessagesSheet: some View {
        NavigationStack {
            Group {
                if activePins.isEmpty {
                    VStack(spacing: 10) {
                        Image(systemName: "pin.slash")
                            .font(.icon(.title2))
                            .foregroundColor(palette.textMuted)
                        Text(app.l10n.t("Aucun message épinglé.", "No pinned messages yet."))
                            .font(.ui(.subheadline))
                            .foregroundColor(palette.textMuted)
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                } else {
                    List(activePins) { item in
                        HStack(alignment: .top, spacing: 10) {
                            Button {
                                showPins = false
                                jumpToMessageID = item.id
                            } label: {
                                VStack(alignment: .leading, spacing: 4) {
                                    HStack(spacing: 6) {
                                        Text(item.authorName).font(.ui(.caption, .bold)).foregroundColor(palette.textSecondary)
                                        Text(Self.timeFormatter.string(from: item.date)).font(.ui(.caption2)).foregroundColor(palette.textMuted)
                                    }
                                    Text(item.text.isEmpty ? app.l10n.t("Pièce jointe", "Attachment") : item.text)
                                        .font(.ui(.body))
                                        .foregroundColor(palette.textPrimary)
                                        .lineLimit(4)
                                }
                                .frame(maxWidth: .infinity, alignment: .leading)
                            }
                            .buttonStyle(.plain)

                            if canPin {
                                Button(role: .destructive) {
                                    app.pinMessage(in: destination, item: item)
                                } label: {
                                    Image(systemName: "pin.slash")
                                        .font(.icon(.caption, .semibold))
                                        .foregroundColor(palette.dangerText)
                                        .padding(6)
                                }
                                .buttonStyle(.plain)
                            }
                        }
                        .listRowBackground(palette.surface)
                    }
                    .scrollContentBackground(.hidden)
                }
            }
            .background(palette.bg)
            .navigationTitle(app.l10n.pinnedMessages)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button(app.l10n.done) { showPins = false } } }
        }
    }

    @State private var searchQuery = ""
    private var mentionRows: [ChannelMessage] {
        guard serverBase == app.activeServerURL else { return [] }
        return (app.recentMentions ?? []).filter { message in
            app.channels.contains { $0.id == message.channel || $0.textId == message.channel }
        }
    }

    private func openMentionMessage(_ message: ChannelMessage) {
        guard let base = serverBase, base == app.activeServerURL,
              let room = app.channels.first(where: { $0.id == message.channel || $0.textId == message.channel }) else { return }
        showingMentions = false
        if message.channel == targetKey {
            jumpToMessageID = message.id
        } else {
            app.pendingJumpTarget = .init(key: message.channel, messageID: message.id)
            app.pendingChatNavigation = .channel(serverURL: base, channelID: message.channel, title: "#\(room.name)")
        }
    }

    @ViewBuilder private var mentionsList: some View {
        if app.recentMentions == nil && app.serverConnected {
            ProgressView()
        } else if mentionRows.isEmpty {
            Text(app.l10n.t("Aucun résultat.", "No results.")).foregroundColor(palette.textMuted)
        } else {
            List(mentionRows, id: \.id) { message in
                let item = message.toChatItem()
                let room = app.channels.first { $0.id == message.channel || $0.textId == message.channel }
                Button { openMentionMessage(message) } label: {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("\(item.authorName) · #\(room?.name ?? message.channel)")
                            .font(.ui(.caption, .bold)).foregroundColor(palette.textSecondary)
                        Text(item.text).font(.ui(.subheadline)).foregroundColor(palette.textPrimary).lineLimit(3)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .buttonStyle(.plain)
                .listRowBackground(palette.surface)
            }
            .scrollContentBackground(.hidden)
        }
    }

    private var searchMessagesSheet: some View {
        NavigationStack {
            VStack(spacing: 0) {
                HStack {
                    Image(systemName: "magnifyingglass").foregroundColor(palette.textMuted)
                    TextField(app.l10n.searchPlaceholder, text: $searchQuery)
                        .submitLabel(.search)
                        .onSubmit { app.searchMessages(in: destination, query: searchQuery) }
                }
                .padding(10)
                .background(palette.surfaceElevated, in: RoundedRectangle(cornerRadius: 12))
                .padding()

                if activeSearchResults.isEmpty {
                    VStack(spacing: 8) {
                        Spacer()
                        Text(app.l10n.t("Aucun résultat.", "No results."))
                            .font(.ui(.subheadline))
                            .foregroundColor(palette.textMuted)
                        Spacer()
                    }
                } else {
                    List(activeSearchResults) { item in
                        Button {
                            showSearch = false
                            jumpToMessageID = item.id
                        } label: {
                            VStack(alignment: .leading, spacing: 4) {
                                HStack(spacing: 6) {
                                    Text(item.authorName).font(.ui(.caption, .bold)).foregroundColor(palette.textSecondary)
                                    Text(Self.timeFormatter.string(from: item.date)).font(.ui(.caption2)).foregroundColor(palette.textMuted)
                                }
                                Text(item.text).font(.ui(.subheadline)).foregroundColor(palette.textPrimary)
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                        }
                        .buttonStyle(.plain)
                        .listRowBackground(palette.surface)
                    }
                    .scrollContentBackground(.hidden)
                }
            }
            .background(palette.bg)
            .navigationTitle(app.l10n.t("Rechercher", "Search"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button(app.l10n.done) { showSearch = false } } }
        }
    }

    private var serverMembersSheet: some View {
        NavigationStack {
            let online = app.members.filter { $0.online && $0.left != true }
            let offline = app.members.filter { !$0.online && $0.left != true }
            List {
                Section("\(app.l10n.online) (\(online.count))") {
                    ForEach(online) { m in
                        Button {
                            showMembers = false
                            DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { card = PersonCardTarget(m, on: serverBase ?? app.activeServerURL) }
                        } label: {
                            HStack(spacing: 10) {
                                RooftopAvatarView(name: m.name, avatarID: m.avatar, serverBase: serverBase, isHome: false, colorHex: app.roleColorHex(for: m) ?? m.color, size: 32, status: m.status ?? "online")
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(m.name).foregroundColor(Color(hexString: app.roleColorHex(for: m)) ?? palette.textPrimary)
                                    if let mood = m.mood, !mood.isEmpty {
                                        Text(mood).font(.ui(.caption)).foregroundColor(palette.textMuted)
                                    }
                                }
                                Spacer()
                                MemberBadgesRow(rooftopTeam: m.rooftopTeam == true, bot: m.bot == true, early26: m.early26 == true, o4b: m.o4b == true, werewolf: m.werewolf == true)
                            }
                        }
                        .listRowBackground(palette.surface)
                    }
                }
                if !offline.isEmpty {
                    Section("\(app.l10n.offline) (\(offline.count))") {
                        ForEach(offline.prefix(80)) { m in
                            Button {
                                showMembers = false
                                DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { card = PersonCardTarget(m, on: serverBase ?? app.activeServerURL) }
                            } label: {
                                HStack(spacing: 10) {
                                    RooftopAvatarView(name: m.name, avatarID: m.avatar, serverBase: serverBase, isHome: false, colorHex: m.color, size: 30, status: "offline")
                                    Text(m.name).foregroundColor(palette.textMuted)
                                }
                            }
                            .buttonStyle(.plain)
                            .opacity(0.6)
                            .listRowBackground(palette.surface)
                        }
                    }
                }
            }
            .scrollContentBackground(.hidden)
            .background(palette.bg)
            .navigationTitle(app.l10n.members)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button(app.l10n.done) { showMembers = false } } }
        }
    }

    private static let timeFormatter: DateFormatter = {
        let df = DateFormatter()
        df.timeStyle = .short
        df.dateStyle = .none
        return df
    }()

    private static let dateHeaderFormatter: DateFormatter = {
        let df = DateFormatter()
        df.dateStyle = .medium
        df.timeStyle = .none
        return df
    }()
}

/// Native inline audio player for voice notes and audio attachments (replaces external Safari link).
private struct InlineAudioPlayerView: View {
    let url: URL
    let title: String
    let size: Int64?

    @Environment(\.rooftopPalette) private var palette
    @State private var player: AVPlayer?
    @State private var isPlaying = false

    var body: some View {
        HStack(spacing: 10) {
            Button {
                togglePlayback()
            } label: {
                Image(systemName: isPlaying ? "pause.fill" : "play.fill")
                    .font(.icon(size: 15, weight: .bold))
                    .foregroundColor(.white)
                    .frame(width: 36, height: 36)
                    .background(palette.accent, in: Circle())
            }
            .buttonStyle(.plain)

            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .font(.ui(.subheadline, .medium))
                    .foregroundColor(palette.textPrimary)
                    .lineLimit(1)
                HStack(spacing: 6) {
                    Image(systemName: "waveform")
                        .font(.icon(.caption2))
                        .foregroundColor(palette.accent)
                    if let size, size > 0 {
                        Text(ByteCountFormatter.string(fromByteCount: size, countStyle: .file))
                            .font(.ui(.caption2))
                            .foregroundColor(palette.textMuted)
                    }
                }
            }
            Spacer()
        }
        .padding(10)
        .frame(maxWidth: 260)
        .background(palette.surfaceElevated, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(palette.border, lineWidth: 1))
        .onDisappear {
            player?.pause()
            isPlaying = false
        }
    }

    private func togglePlayback() {
        if isPlaying {
            player?.pause()
            isPlaying = false
            return
        }
        if player == nil {
            let p = AVPlayer(url: url)
            NotificationCenter.default.addObserver(forName: .AVPlayerItemDidPlayToEndTime, object: p.currentItem, queue: .main) { _ in
                isPlaying = false
                p.seek(to: .zero)
            }
            player = p
        }
        try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .default)
        try? AVAudioSession.sharedInstance().setActive(true)
        player?.play()
        isPlaying = true
    }
}

/// What was written of a picture, for the eyes too: two lines, all of it once touched. VoiceOver reads it on the picture.
private struct ImageDescription: View {
    @Environment(\.rooftopPalette) private var palette
    let words: String
    @State private var whole = false

    var body: some View {
        Text(words)
            .font(.ui(.caption))
            .foregroundColor(palette.textMuted)
            .lineLimit(whole ? nil : 2)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: 260, alignment: .leading)
            .contentShape(Rectangle())
            .onTapGesture { whole.toggle() }
            .accessibilityHidden(true)
    }
}

/// Over an image marked as a spoiler, until it is tapped.
struct SpoilerCover: View {
    @EnvironmentObject private var app: AppModel

    var body: some View {
        Rectangle()
            .fill(.ultraThinMaterial)
            .overlay(
                Label(app.l10n.t("Appuie pour révéler", "Tap to reveal spoiler"), systemImage: "eye.slash.fill")
                    .font(.ui(.caption, .bold))
                    .foregroundColor(.white)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 6)
                    .background(.black.opacity(0.65), in: Capsule())
            )
    }
}

/// Fetches and decrypts an AES-256-GCM E2EE attachment strictly in memory (nothing in the clear on the disk, but what the viewer holds while it is open).
private struct EncryptedAttachmentView: View {
    let file: FileRef
    let serverBase: String?
    let isHome: Bool
    let isHiddenSpoiler: Bool
    let onReveal: () -> Void
    let onOpen: () -> Void

    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette
    @State private var decodedPreview: UIImage?
    @State private var failed = false

    var body: some View {
        let mediaSize = ChatMediaSizing.fittedSize(width: file.width, height: file.height, maxWidth: DmSide.media, maxHeight: 280)
        Group {
            if file.isImage {
                if let uiImage = decodedPreview {
                    Button {
                        if isHiddenSpoiler { onReveal() } else { onOpen() }
                    } label: {
                        Image(uiImage: uiImage)
                            .resizable()
                            .scaledToFit()
                            .frame(width: mediaSize.width, height: mediaSize.height)
                            .background(palette.surfaceElevated)
                            .overlay {
                                if isHiddenSpoiler { SpoilerCover() }
                            }
                            .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                            .overlay(alignment: .topLeading) {
                                Image(systemName: "lock.fill")
                                    .font(.icon(size: 10, weight: .bold))
                                    .foregroundColor(palette.success)
                                    .padding(5)
                                    .background(.black.opacity(0.6), in: Circle())
                                    .padding(6)
                            }
                    }
                    .buttonStyle(.plain)
                } else {
                    ZStack {
                        if failed {
                            RoundedRectangle(cornerRadius: 12, style: .continuous)
                                .fill(palette.surfaceElevated)
                                .overlay {
                                    Label(app.l10n.t("Image chiffrée indisponible", "Encrypted image unavailable"), systemImage: "lock.slash")
                                        .font(.ui(.caption))
                                        .foregroundColor(palette.textMuted)
                                        .padding(.horizontal, 10)
                                }
                        } else {
                            MediaSkeletonPlaceholder(cornerRadius: 12)
                        }
                    }
                    .frame(width: mediaSize.width, height: mediaSize.height)
                    .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                }
            } else {
                Button(action: onOpen) {
                    HStack(spacing: 10) {
                        Image(systemName: file.isVideo ? "play.circle.fill" : "lock.doc.fill")
                            .foregroundColor(palette.success)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(file.name ?? app.l10n.t("Fichier chiffré", "Encrypted file"))
                                .font(.ui(.subheadline, .medium))
                                .foregroundColor(palette.textPrimary)
                                .lineLimit(1)
                            if let size = file.size, size > 0 {
                                Text(ByteCountFormatter.string(fromByteCount: size, countStyle: .file))
                                    .font(.ui(.caption2))
                                    .foregroundColor(palette.textMuted)
                            }
                        }
                        Spacer()
                        Image(systemName: "chevron.right")
                            .foregroundColor(palette.textSecondary)
                    }
                    .padding(10)
                    .background(palette.surfaceElevated, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                }
                .buttonStyle(.plain)
            }
        }
        .task(id: file.id) {
            guard file.isImage, decodedPreview == nil else { return }
            if let data = await app.loadDecryptedAttachment(fileID: file.id, serverBase: serverBase, isHome: isHome) {
                decodedPreview = await Task.detached(priority: .userInitiated) {
                    RooftopImageDecoder.downsample(data: data, maxPixelSize: RooftopImageDecoder.inlineChatMaxPixelSize)
                }.value
            }
            failed = decodedPreview == nil
        }
    }
}

/// Sleek sheet showing Post-Quantum OpenMLS X-Wing E2EE status, 30-digit Safety Code, Key Transparency
/// verification, and 1-click opt-in toggle for 1:1 & Group DMs.
struct E2eeSessionSheet: View {
    let destination: ChatDestination

    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette
    @Environment(\.dismiss) private var dismiss

    private var isEncrypted: Bool { app.isDestinationEncrypted(destination) }
    private var status: E2eeStatus? {
        _ = app.e2eeRevision
        return app.e2eeStatus(for: destination)
    }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    HStack(spacing: 12) {
                        Image(systemName: isEncrypted ? "lock.shield.fill" : "cloud.fill")
                            .font(.icon(.title2))
                            .foregroundColor(isEncrypted ? palette.success : palette.accent)
                        VStack(alignment: .leading, spacing: 3) {
                            Text(
                                isEncrypted
                                    ? app.l10n.t("Chiffrement de bout en bout actif", "End-to-end encryption active")
                                    : app.l10n.t("Messages synchronisés sur tous tes appareils", "Messages synced across all your devices")
                            )
                            .font(.ui(.subheadline, .semibold))
                            .foregroundColor(palette.textPrimary)
                            Text(
                                isEncrypted
                                    ? app.l10n.t("Protégé par OpenMLS X-Wing post-quantique (ML-KEM-768 + X25519). Le serveur ne peut pas lire ces messages.", "Protected by post-quantum OpenMLS X-Wing (ML-KEM-768 + X25519). The server cannot read these messages.")
                                    : app.l10n.t("Les appels vocaux et vidéo sont chiffrés de bout en bout sur serveurs compatibles. Tu peux activer le chiffrement E2EE à tout moment pour cette discussion.", "Voice and video calls are end-to-end encrypted on compatible servers. You can enable E2EE anytime for this conversation.")
                            )
                            .font(.ui(.caption))
                            .foregroundColor(palette.textSecondary)
                        }
                    }
                    .padding(.vertical, 4)

                    if case .direct(let targetID, _, _) = destination, app.canEnableDmE2ee(targetID) {
                        Button {
                            UIImpactFeedbackGenerator(style: .medium).impactOccurred()
                            app.setDmE2ee(targetID: targetID, enabled: !isEncrypted)
                            dismiss()
                        } label: {
                            HStack {
                                Spacer()
                                Label(
                                    isEncrypted
                                        ? app.l10n.t("Désactiver pour les nouveaux messages", "Turn off for new messages")
                                        : app.l10n.t("Activer le chiffrement", "Enable encryption"),
                                    systemImage: isEncrypted ? "lock.open" : "lock.shield.fill"
                                )
                                .font(.ui(.subheadline, .semibold))
                                .foregroundColor(isEncrypted ? palette.warning : palette.success)
                                Spacer()
                            }
                        }
                    }
                }
                .listRowBackground(palette.surface)

                if let session = status?.session {
                    Section(app.l10n.t("Code de sécurité (X-Wing)", "Safety Code (X-Wing)")) {
                        VStack(alignment: .leading, spacing: 8) {
                            Text(session.safetyCode)
                                .font(.system(.body, design: .monospaced).weight(.semibold))
                                .foregroundColor(palette.textPrimary)
                                .textSelection(.enabled)
                            HStack {
                                Text("\(app.l10n.t("Époque", "Epoch")) \(session.epoch) · \(session.deviceCount) \(app.l10n.t("appareils", "devices"))")
                                    .font(.ui(.caption))
                                    .foregroundColor(palette.textMuted)
                                Spacer()
                                Button {
                                    UIPasteboard.general.string = session.safetyCode
                                    app.showToast(app.l10n.t("Code de sécurité copié", "Safety code copied"))
                                } label: {
                                    Label(app.l10n.copyText, systemImage: "doc.on.doc")
                                        .font(.ui(.caption, .semibold))
                                }
                            }
                        }
                        .padding(.vertical, 4)
                    }
                    .listRowBackground(palette.surface)
                }

                if let kt = status?.kt {
                    Section(app.l10n.t("Transparence des clés", "Key Transparency")) {
                        HStack(spacing: 10) {
                            Image(systemName: kt.verified ? "checkmark.seal.fill" : "exclamationmark.triangle.fill")
                                .foregroundColor(kt.verified ? palette.success : palette.dangerText)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(
                                    kt.verified
                                        ? app.l10n.t("Journal des clés vérifié", "Key log verified")
                                        : (kt.mismatch ?? app.l10n.t("Alerte de vérification des clés", "Key verification mismatch"))
                                )
                                .font(.ui(.subheadline, .medium))
                                .foregroundColor(palette.textPrimary)
                                Text("Tree #\(kt.treeSize) · \(kt.deviceCount) \(app.l10n.t("appareils", "devices"))")
                                    .font(.ui(.caption))
                                    .foregroundColor(palette.textMuted)
                            }
                        }
                    }
                    .listRowBackground(palette.surface)
                }

                if case .direct = destination {
                    Section(app.l10n.t("Coffre de clés du compte", "Account Key Vault")) {
                        HStack {
                            Text(app.l10n.t("État du coffre", "Vault status"))
                                .foregroundColor(palette.textPrimary)
                            Spacer()
                            Text(
                                app.e2eeVaultState == "ready"
                                    ? app.l10n.t("Déverrouillé", "Unlocked")
                                    : (app.e2eeVaultState == "locked" ? app.l10n.t("Verrouillé", "Locked") : app.l10n.t("Initialisation…", "Initializing…"))
                            )
                            .font(.ui(.caption, .bold))
                            .foregroundColor(app.e2eeVaultState == "ready" ? palette.success : palette.warning)
                        }
                        Button {
                            dismiss()
                            DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) {
                                app.showE2eeVaultSheet = true
                            }
                        } label: {
                            Label(
                                app.e2eeVaultState == "locked"
                                    ? app.l10n.t("Déverrouiller le coffre", "Unlock key vault")
                                    : app.l10n.t("Gérer la clé de récupération", "Manage recovery key"),
                                systemImage: "key.fill"
                            )
                        }
                    }
                    .listRowBackground(palette.surface)
                }
            }
            .scrollContentBackground(.hidden)
            .background(palette.bg)
            .navigationTitle(app.l10n.t("Chiffrement E2EE", "E2EE Encryption"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button(app.l10n.done) { dismiss() }
                }
            }
        }
    }
}

/// A finger that starts by going up or down reads the conversation: whatever it does next, the message holds still.
struct MessageDrag: Equatable {
    private(set) var offset: CGFloat = 0
    private var sideways: Bool?

    mutating func moved(dx: CGFloat, dy: CGFloat, start: CGFloat, direct: Bool) {
        // Leave the leading edge to NavigationStack's interactive back gesture.
        guard start > 24 else { return }
        if sideways == nil { sideways = abs(dx) > abs(dy) * 1.4 }
        offset = sideways == true && (!direct || dx > 0) ? max(-58, min(dx * 0.55, 58)) : 0
    }
}

enum MessageSwipe: Equatable {
    case channels, reply

    static func action(dx: CGFloat, dy: CGFloat, start: CGFloat, direct: Bool) -> MessageSwipe? {
        guard start > 24, abs(dx) >= 80, abs(dx) > abs(dy) * 1.4 else { return nil }
        if direct { return dx > 0 ? .reply : nil }
        return dx > 0 ? .channels : .reply
    }
}

private struct SwipeToReplyModifier: ViewModifier {
    let direct: Bool
    let onChannels: () -> Void
    let onTrigger: () -> Void
    /// Back to nothing by itself when the list takes the finger over: a message never stays out of line.
    @GestureState(resetTransaction: Transaction(animation: .spring(response: 0.25, dampingFraction: 0.8))) private var drag = MessageDrag()
    private var dragOffset: CGFloat { drag.offset }

    func body(content: Content) -> some View {
        ZStack(alignment: dragOffset < 0 ? .trailing : .leading) {
            if abs(dragOffset) > 8 {
                Image(systemName: !direct && dragOffset > 0 ? "list.bullet" : "arrowshape.turn.up.left.fill")
                    .font(.icon(size: 14, weight: .semibold))
                    .foregroundColor(.accentColor)
                    .opacity(min(1.0, Double(abs(dragOffset)) / 44.0))
                    .padding(.horizontal, 4)
            }
            content
                .offset(x: dragOffset)
                .simultaneousGesture(
                    DragGesture(minimumDistance: 18, coordinateSpace: .global)
                        .updating($drag) { value, drag, _ in
                            drag.moved(dx: value.translation.width, dy: value.translation.height,
                                       start: value.startLocation.x, direct: direct)
                        }
                        .onEnded { value in
                            switch MessageSwipe.action(dx: value.translation.width, dy: value.translation.height,
                                                       start: value.startLocation.x, direct: direct) {
                            case .channels: onChannels()
                            case .reply: onTrigger()
                            case nil: break
                            }
                        }
                )
        }
    }
}

/// How to leave this screen.
@MainActor
private final class WayBack {
    var leave: DismissAction?
    func back() { leave?() }
}

private struct WayBackReader: View {
    let way: WayBack
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        way.leave = dismiss
        return Color.clear.accessibilityHidden(true)
    }
}

/// Whether the end of the conversation is on screen, plus unobserved layout geometry so scrolling
/// never forces full `ChatView.body` recomposition.
@MainActor
private final class BottomWatch: ObservableObject {
    @Published private(set) var isNear = true
    private(set) var viewportHeight: CGFloat = 0
    private(set) var contentHeight: CGFloat = 0

    func set(_ near: Bool) {
        if near != isNear { isNear = near }
    }

    func updateViewportHeight(_ raw: CGFloat) {
        let next = ChatScrollLogic.stabilizedViewportHeight(current: viewportHeight, measured: raw)
        if next != viewportHeight {
            viewportHeight = next
        }
    }

    func updateMetrics(contentHeight rawContent: CGFloat, visibleHeight rawVisible: CGFloat) {
        let rounded = floor(rawContent)
        if rounded.isFinite, rounded >= 0, abs(rounded - contentHeight) >= 2 {
            contentHeight = rounded
        }
        updateViewportHeight(rawVisible)
    }

    func shortListMinHeight(hasAnyMessages: Bool, itemCount: Int) -> CGFloat? {
        ChatScrollLogic.shouldApplyMinHeight(
            hasAnyMessages: hasAnyMessages,
            itemCount: itemCount,
            contentHeight: contentHeight,
            viewportHeight: viewportHeight
        ) ? viewportHeight : nil
    }

    func resetForConversationSwitch() {
        contentHeight = 0
        isNear = true
    }
}

/// Tracks genuine touch interaction phase on iOS 18+ so `isUserDragging` can never get stuck `true`
/// when `UIScrollView` cancels a SwiftUI `DragGesture`.
private struct ChatScrollPhaseModifier: ViewModifier {
    let onInteractingChanged: (Bool) -> Void

    func body(content: Content) -> some View {
        if #available(iOS 18.0, *) {
            content.onScrollPhaseChange { _, phase in
                onInteractingChanged(phase == .interacting || phase == .tracking)
            }
        } else {
            content
        }
    }
}

private struct ToBottomButton: View {
    @ObservedObject var bottom: BottomWatch
    let go: () -> Void
    @Environment(\.rooftopPalette) private var palette

    var body: some View {
        if !bottom.isNear {
            Button(action: go) {
                Image(systemName: "arrow.down")
                    .font(.icon(size: 14, weight: .bold))
                    .foregroundColor(.white)
                    .frame(width: 36, height: 36)
                    .background(palette.accent, in: Circle())
                    .shadow(color: .black.opacity(0.3), radius: 6, y: 2)
            }
            .padding(.trailing, 14)
            .padding(.bottom, 12)
        }
    }
}

private struct BottomAnchorMaxYKey: PreferenceKey {
    static var defaultValue: CGFloat? = nil
    static func reduce(value: inout CGFloat?, nextValue: () -> CGFloat?) {
        if let next = nextValue() {
            value = next
        }
    }
}

/// Reads exact UIScrollView scroll metrics on iOS 18+ without putting GeometryReaders inside LazyVStack.
private struct ChatScrollMetricsModifier: ViewModifier {
    let onMetrics: (ChatScrollMetrics) -> Void

    func body(content: Content) -> some View {
        if #available(iOS 18.0, *) {
            content.onScrollGeometryChange(for: ChatScrollMetrics.self) { geo in
                ChatScrollMetrics(
                    contentHeight: floor(geo.contentSize.height),
                    visibleMaxY: floor(geo.visibleRect.maxY),
                    visibleHeight: floor(geo.visibleRect.height)
                )
            } action: { _, metrics in
                onMetrics(metrics)
            }
        } else {
            content
        }
    }
}

/// iOS 16-17 fallback bottom anchor tracking; on iOS 18+, `onScrollGeometryChange` owns bottom proximity directly.
private struct LegacyBottomAnchorReader: ViewModifier {
    let enabled: Bool
    let onAppearBottom: () -> Void
    let onDisappearBottom: () -> Void

    func body(content: Content) -> some View {
        if #available(iOS 18.0, *) {
            content
        } else {
            content
                .background {
                    if enabled {
                        GeometryReader { anchor in
                            Color.clear.preference(
                                key: BottomAnchorMaxYKey.self,
                                value: anchor.frame(in: .named("chatScroll")).maxY
                            )
                        }
                    }
                }
                .onAppear(perform: onAppearBottom)
                .onDisappear(perform: onDisappearBottom)
        }
    }
}

/// Opens on the last message without `.sizeChanges` anchoring, which fights `LazyVStack` height re-estimation
/// on variable-height channels and causes infinite empty-space oscillation above the composer.
private struct ChatScrollAnchorModifier: ViewModifier {
    func body(content: Content) -> some View {
        if #available(iOS 18.0, *) {
            content.defaultScrollAnchor(.bottom, for: .initialOffset)
        } else {
            content
        }
    }
}

private struct ChatLoadingSkeletonView: View {
    let connectingLabel: String?
    @Environment(\.rooftopPalette) private var palette
    @State private var pulse = false

    private static let rows: [(authorWidth: CGFloat, line1: CGFloat, line2: CGFloat?)] = [
        (86, 210, 145),
        (110, 175, nil),
        (74, 240, 190),
        (98, 160, 110),
        (82, 220, nil),
    ]

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            if let connectingLabel {
                HStack(spacing: 6) {
                    ProgressView()
                        .scaleEffect(0.75)
                    Text(connectingLabel)
                        .font(.ui(.caption, .medium))
                        .foregroundColor(palette.textMuted)
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 5)
                .background(palette.surfaceElevated, in: Capsule())
                .frame(maxWidth: .infinity, alignment: .center)
                .padding(.bottom, 4)
            }

            ForEach(Array(Self.rows.enumerated()), id: \.offset) { _, row in
                HStack(alignment: .top, spacing: 10) {
                    Circle()
                        .fill(palette.surfaceElevated)
                        .frame(width: 36, height: 36)
                    VStack(alignment: .leading, spacing: 6) {
                        RoundedRectangle(cornerRadius: 4, style: .continuous)
                            .fill(palette.surfaceHighlight)
                            .frame(width: row.authorWidth, height: 11)
                        RoundedRectangle(cornerRadius: 6, style: .continuous)
                            .fill(palette.surfaceElevated)
                            .frame(maxWidth: row.line1, minHeight: 13, maxHeight: 13)
                        if let line2 = row.line2 {
                            RoundedRectangle(cornerRadius: 6, style: .continuous)
                                .fill(palette.surfaceElevated)
                                .frame(maxWidth: line2, minHeight: 13, maxHeight: 13)
                        }
                    }
                    Spacer(minLength: 0)
                }
            }
        }
        .padding(.vertical, 14)
        .opacity(pulse ? 0.52 : 0.92)
        .onAppear {
            withAnimation(.easeInOut(duration: 0.9).repeatForever(autoreverses: true)) {
                pulse = true
            }
        }
        .accessibilityHidden(true)
    }
}
