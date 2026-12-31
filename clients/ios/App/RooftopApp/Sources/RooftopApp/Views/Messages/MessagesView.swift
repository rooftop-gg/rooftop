import SwiftUI

public enum RecentConversationItem: Identifiable, Equatable {
    case friend(Person)
    case group(GroupChat)

    public var id: String {
        switch self {
        case .friend(let p): return p.id
        case .group(let g): return g.id
        }
    }
}

public struct MessagesView: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette

    @State private var activeChat: ChatDestination?
    @State private var searchText = ""
    @State private var subTab = 0 // 0 = Discussions (unified recent), 1 = Friends (online/offline)
    @State private var showAddFriend = false
    @State private var card: PersonCardTarget?
    @State private var showCreateGroup = false
    @State private var info: ConversationInfoTarget?
    @State private var launching = false
    @State private var voiceError: String?

    public init() {}

    /// mobile conversation ordering (pinned first, then unread and latest timestamp):
    /// pinned first -> latest message timestamp (`lastAt`) descending -> active voice/call -> online -> alphabetical.
    /// Hidden conversations stay out of the main Discussions feed until a new message unhides them.
    public static func orderRecentConversations(
        friends: [Person],
        groups: [GroupChat],
        localLastAt: [String: Int64],
        activeCallIDs: Set<String>,
        pinnedIDs: Set<String> = [],
        hiddenIDs: Set<String> = []
    ) -> [RecentConversationItem] {
        var entries: [(item: RecentConversationItem, pinned: Int, lastAt: Int64, tier: Int, sortName: String)] = []
        entries.reserveCapacity(friends.count + groups.count)
        for g in groups where !hiddenIDs.contains(g.id) {
            let at = max(g.lastAt, localLastAt[g.id] ?? 0)
            let tier = activeCallIDs.contains(g.id) ? 0 : 1
            entries.append((.group(g), pinnedIDs.contains(g.id) ? 0 : 1, at, tier, g.displayTitle.lowercased()))
        }
        for f in friends where !hiddenIDs.contains(f.id) {
            let at = max(f.lastAt, localLastAt[f.id] ?? 0)
            let isOnline = f.online && f.effectiveStatus != "offline"
            let inVoice = activeCallIDs.contains(f.id) || (isOnline && f.whereInfo?.room != nil)
            let tier = inVoice ? 0 : (isOnline ? 1 : 2)
            let shown = (f.displayName?.isEmpty == false ? f.displayName! : f.name).lowercased()
            entries.append((.friend(f), pinnedIDs.contains(f.id) ? 0 : 1, at, tier, shown))
        }
        entries.sort { a, b in
            if a.pinned != b.pinned { return a.pinned < b.pinned }
            if a.lastAt != b.lastAt { return a.lastAt > b.lastAt }
            if a.tier != b.tier { return a.tier < b.tier }
            return a.sortName < b.sortName
        }
        return entries.map(\.item)
    }

    /// Thread-safe cache of locale-scoped `DateFormatter`s so scrolling never allocates formatters per row.
    private enum TimeFormatCache {
        private static let lock = NSLock()
        private static var store: [String: DateFormatter] = [:]

        static func formatter(locale: Locale, key: String, build: (Locale) -> DateFormatter) -> DateFormatter {
            let cacheKey = "\(locale.identifier)|\(key)"
            lock.lock()
            defer { lock.unlock() }
            if let hit = store[cacheKey] { return hit }
            let created = build(locale)
            store[cacheKey] = created
            return created
        }
    }

    /// Smart compact timestamp for conversation rows:
    /// today -> "14:32", yesterday -> "Hier"/"Yesterday", last 6 days -> weekday ("Lun"/"Mon"), older -> "12 déc".
    public static func formatConversationTime(_ ms: Int64, now: Date = Date(), locale: Locale = .current) -> String {
        guard ms > 0 else { return "" }
        let date = Date(timeIntervalSince1970: Double(ms) / 1000.0)
        var cal = Calendar.current
        cal.locale = locale
        if cal.isDate(date, inSameDayAs: now) {
            let df = TimeFormatCache.formatter(locale: locale, key: "time") { loc in
                let f = DateFormatter()
                f.locale = loc
                f.dateStyle = .none
                f.timeStyle = .short
                return f
            }
            return df.string(from: date)
        }
        if let yesterday = cal.date(byAdding: .day, value: -1, to: now), cal.isDate(date, inSameDayAs: yesterday) {
            let df = TimeFormatCache.formatter(locale: locale, key: "rel") { loc in
                let f = DateFormatter()
                f.locale = loc
                f.dateStyle = .short
                f.timeStyle = .none
                f.doesRelativeDateFormatting = true
                return f
            }
            return df.string(from: date).localizedCapitalized
        }
        let days = cal.dateComponents([.day], from: cal.startOfDay(for: date), to: cal.startOfDay(for: now)).day ?? 99
        if days > 1 && days < 7 {
            let df = TimeFormatCache.formatter(locale: locale, key: "dow") { loc in
                let f = DateFormatter()
                f.locale = loc
                f.setLocalizedDateFormatFromTemplate("EEE")
                return f
            }
            return df.string(from: date).replacingOccurrences(of: ".", with: "").localizedCapitalized
        }
        let sameYear = cal.component(.year, from: date) == cal.component(.year, from: now)
        let df = TimeFormatCache.formatter(locale: locale, key: sameYear ? "dMMM" : "dMMMyy") { loc in
            let f = DateFormatter()
            f.locale = loc
            f.setLocalizedDateFormatFromTemplate(sameYear ? "dMMM" : "dMMMyy")
            return f
        }
        return df.string(from: date)
    }

    /// High-contrast readable accent for text on dark/pinned surfaces (>= 6.5:1 WCAG AA).
    private var readableAccentText: Color {
        palette.accentText
    }

    private var activeLocale: Locale {
        Locale(identifier: app.lang.rawValue)
    }

    private var filteredFriends: [Person] {
        let q = searchText.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !q.isEmpty else { return app.friends }
        return app.friends.filter {
            $0.name.lowercased().contains(q)
                || ($0.displayName?.lowercased().contains(q) ?? false)
        }
    }

    private var recentConversations: [RecentConversationItem] {
        let activeCalls = Set(app.activeDMCalls.compactMap { $0.value.isEmpty ? nil : $0.key })
        let pinned = Set(app.dmPrefs.values.compactMap { $0.pinned == true ? $0.with : nil })
        let searching = !searchText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        let hidden = searching ? Set<String>() : Set(app.dmPrefs.values.compactMap { $0.hidden == true ? $0.with : nil })
        return Self.orderRecentConversations(
            friends: filteredFriends,
            groups: filteredGroups,
            localLastAt: [:],
            activeCallIDs: activeCalls,
            pinnedIDs: pinned,
            hiddenIDs: hidden
        )
    }

    private func effectiveLastAt(id: String, serverLastAt: Int64) -> Int64 {
        serverLastAt
    }

    private var onlineFriends: [Person] {
        filteredFriends.filter { $0.online && $0.effectiveStatus != "offline" }
            .sorted { a, b in
                let ap = app.isDmPinned(a.id) ? 0 : 1
                let bp = app.isDmPinned(b.id) ? 0 : 1
                if ap != bp { return ap < bp }
                let aa = effectiveLastAt(id: a.id, serverLastAt: a.lastAt)
                let ba = effectiveLastAt(id: b.id, serverLastAt: b.lastAt)
                if aa != ba { return aa > ba }
                return a.homeName.lowercased() < b.homeName.lowercased()
            }
    }

    private var offlineFriends: [Person] {
        filteredFriends.filter { !$0.online || $0.effectiveStatus == "offline" }
            .sorted { a, b in
                let ap = app.isDmPinned(a.id) ? 0 : 1
                let bp = app.isDmPinned(b.id) ? 0 : 1
                if ap != bp { return ap < bp }
                let aa = effectiveLastAt(id: a.id, serverLastAt: a.lastAt)
                let ba = effectiveLastAt(id: b.id, serverLastAt: b.lastAt)
                if aa != ba { return aa > ba }
                return a.homeName.lowercased() < b.homeName.lowercased()
            }
    }

    private var filteredGroups: [GroupChat] {
        let q = searchText.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let base = q.isEmpty ? app.groups : app.groups.filter { $0.displayTitle.lowercased().contains(q) }
        return base.sorted { a, b in
            let ap = app.isDmPinned(a.id) ? 0 : 1
            let bp = app.isDmPinned(b.id) ? 0 : 1
            if ap != bp { return ap < bp }
            let aa = effectiveLastAt(id: a.id, serverLastAt: a.lastAt)
            let ba = effectiveLastAt(id: b.id, serverLastAt: b.lastAt)
            if aa != ba { return aa > ba }
            return a.displayTitle.lowercased() < b.displayTitle.lowercased()
        }
    }

    public var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                // Segmented switch pinned above the list so sub-tab switches cleanly isolate scroll identity.
                Picker("", selection: $subTab) {
                    Text(app.l10n.t("Discussions", "Chats")).tag(0)
                    Text("\(app.l10n.friends) (\(app.friends.filter { $0.official != true }.count))").tag(1)
                }
                .pickerStyle(.segmented)
                .padding(.horizontal, 16)
                .padding(.top, 6)
                .padding(.bottom, 8)

                List {

                // Pending Friend Requests
                if !app.incomingAsks.isEmpty {
                    Section {
                        ForEach(app.incomingAsks) { person in
                            HStack(spacing: 12) {
                                RooftopAvatarView(name: person.name, avatarID: person.avatar, isHome: true, colorHex: person.color, size: 42)
                                Text(person.name)
                                    .font(.ui(.body, .medium))
                                    .foregroundColor(palette.textPrimary)
                                Spacer()
                                Button {
                                    app.homeSocket.removeFriend(id: person.id)
                                } label: {
                                    Image(systemName: "xmark")
                                        .foregroundColor(palette.textSecondary)
                                        .frame(width: 32, height: 32)
                                        .background(palette.surfaceHighlight, in: Circle())
                                }
                                .buttonStyle(.plain)

                                Button {
                                    app.homeSocket.acceptFriend(id: person.id)
                                } label: {
                                    Image(systemName: "checkmark")
                                        .foregroundColor(.white)
                                        .frame(width: 32, height: 32)
                                        .background(palette.success, in: Circle())
                                }
                                .buttonStyle(.plain)
                            }
                            .listRowInsets(EdgeInsets(top: 8, leading: 16, bottom: 8, trailing: 16))
                            .listRowBackground(Color.clear)
                        }
                    } header: {
                        plainSectionHeader(app.l10n.requests)
                    }
                }

                // Outgoing Pending Friend Requests (can view & cancel)
                if !app.outgoingAsked.isEmpty {
                    Section {
                        ForEach(app.outgoingAsked) { person in
                            HStack(spacing: 12) {
                                RooftopAvatarView(name: person.name, avatarID: person.avatar, isHome: true, colorHex: person.color, size: 40)
                                Text(person.name)
                                    .font(.ui(.body))
                                    .foregroundColor(palette.textSecondary)
                                Spacer()
                                Button(app.l10n.cancel) {
                                    app.homeSocket.removeFriend(id: person.id)
                                }
                                .font(.ui(.caption, .semibold))
                                .foregroundColor(palette.dangerText)
                                .buttonStyle(.plain)
                            }
                            .listRowInsets(EdgeInsets(top: 8, leading: 16, bottom: 8, trailing: 16))
                            .listRowBackground(Color.clear)
                        }
                    } header: {
                        plainSectionHeader(app.l10n.t("Demandes envoyées", "Sent requests"))
                    }
                }

                // Pending DM Message Requests
                let history = app.dmRequests.filter { $0.mode != nil }
                if !history.isEmpty {
                    Section {
                        ForEach(history) { row in
                            Button {
                                let dest = ChatDestination.direct(targetID: row.from, title: row.name, isGroup: false)
                                app.prehydrateChat(dest)
                                activeChat = dest
                            } label: {
                                Label(row.name, systemImage: row.mode == "history" ? "clock" : "bubble.left")
                            }
                        }
                    } header: {
                        plainSectionHeader(app.l10n.t("Historique des MP", "DM history"))
                    }
                }
                let requests = app.dmRequests.filter { $0.mode == nil }
                if !requests.isEmpty {
                    Section {
                        ForEach(requests) { req in
                            VStack(alignment: .leading, spacing: 8) {
                                HStack(spacing: 12) {
                                    RooftopAvatarView(name: req.name, avatarID: req.avatar, isHome: true, size: 42)
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(req.name).font(.ui(.subheadline, .semibold)).foregroundColor(palette.textPrimary)
                                        Text(req.preview).font(.ui(.caption)).foregroundColor(palette.textSecondary).lineLimit(2)
                                    }
                                }
                                HStack(spacing: 8) {
                                    Button(app.l10n.t("Accepter", "Accept")) {
                                        app.homeSocket.respondDmRequest(from: req.from, action: "accept")
                                    }
                                    .buttonStyle(.borderedProminent)
                                    .controlSize(.small)

                                    Button(app.l10n.t("Ignorer", "Ignore")) {
                                        app.homeSocket.respondDmRequest(from: req.from, action: "ignore")
                                    }
                                    .buttonStyle(.bordered)
                                    .controlSize(.small)

                                    Button(app.l10n.block, role: .destructive) {
                                        app.homeSocket.respondDmRequest(from: req.from, action: "block")
                                    }
                                    .buttonStyle(.bordered)
                                    .controlSize(.small)
                                }
                            }
                            .listRowInsets(EdgeInsets(top: 10, leading: 16, bottom: 10, trailing: 16))
                            .listRowBackground(Color.clear)
                        }
                    } header: {
                        plainSectionHeader(app.l10n.t("Demandes de messages", "Message requests"))
                    }
                }

                if subTab == 0 {
                    // Full-width unified Discussions list (pinned -> latest timestamp)
                    ForEach(recentConversations) { entry in
                        switch entry {
                        case .group(let group):
                            groupRow(group)
                        case .friend(let friend):
                            friendRow(friend)
                        }
                    }
                } else {
                    // Friends directory grouped by Online / Offline + Groups (presence-focused rows)
                    if !onlineFriends.isEmpty {
                        Section {
                            ForEach(onlineFriends) { friend in
                                friendPresenceRow(friend)
                            }
                        } header: {
                            plainSectionHeader("\(app.l10n.online) (\(onlineFriends.count))")
                        }
                    }

                    if !offlineFriends.isEmpty {
                        Section {
                            ForEach(offlineFriends) { friend in
                                friendPresenceRow(friend)
                            }
                        } header: {
                            plainSectionHeader("\(app.l10n.offline) (\(offlineFriends.count))")
                        }
                    }

                    if !filteredGroups.isEmpty {
                        Section {
                            ForEach(filteredGroups) { group in
                                groupRow(group)
                            }
                        } header: {
                            plainSectionHeader(app.l10n.groups)
                        }
                    }
                }

                if !app.hasSomeoneToWriteTo {
                    firstSteps
                        .listRowBackground(Color.clear)
                        .listRowSeparator(.hidden)
                }
            }
            .id(subTab)
            .listStyle(.plain)
            .scrollContentBackground(.hidden)
            }
            .screenGround()
            .searchable(text: $searchText, placement: .navigationBarDrawer(displayMode: .always), prompt: app.l10n.searchPlaceholder)
            .safeAreaInset(edge: .bottom) {
                if app.voice.session != nil { Color.clear.frame(height: 64) }
            }
            .navigationTitle(app.l10n.tabMessages)
            .toolbar {
                ToolbarItemGroup(placement: .navigationBarTrailing) {
                    Button { showAddFriend = true } label: {
                        Image(systemName: "person.badge.plus")
                    }
                    .accessibilityLabel(app.l10n.t("Ajouter un ami", "Add a friend"))
                    if !app.friends.isEmpty {
                        Button { showCreateGroup = true } label: {
                            Image(systemName: "person.3.fill")
                        }
                        .accessibilityLabel(app.l10n.t("Créer un groupe", "New group"))
                    }
                    FeedbackMenu()
                }
            }
            .navigationDestination(isPresented: Binding(
                get: { activeChat != nil },
                set: { if !$0 { activeChat = nil } }
            )) {
                if let dest = activeChat {
                    ChatView(destination: dest)
                        .id(dest.id)
                }
            }
            .sheet(isPresented: $showAddFriend) {
                AddFriendSheet()
            }
            .sheet(item: $card) { PersonCard(target: $0) }
            .sheet(item: $info) { ConversationInfoView(destination: $0.destination, step: $0.step) }
            .sheet(isPresented: $showCreateGroup) {
                CreateGroupSheet()
            }
            .onAppear { consumePendingDirectNavigation() }
            .onChange(of: app.pendingChatNavigation) { _ in consumePendingDirectNavigation() }
        }
    }

    private func plainSectionHeader(_ title: String) -> some View {
        Text(title.uppercased())
            .font(.ui(.caption2, .bold))
            .foregroundColor(palette.textMuted)
            .textCase(nil)
    }

    /// Two ways to have someone to talk to.
    private var firstSteps: some View {
        VStack(spacing: 12) {
            Image(systemName: "bubble.left")
                .font(.icon(.title3, .medium))
                .foregroundColor(palette.textSecondary)
                .frame(width: 44, height: 44)
                .background(palette.surfaceHighlight, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                .accessibilityHidden(true)
            Text(app.l10n.t("Aucun ami pour l'instant", "No friends yet"))
                .font(.ui(.headline, .bold))
                .foregroundColor(palette.textPrimary)
                .accessibilityAddTraits(.isHeader)
            Text(app.l10n.t("Lance un salon vocal et envoie le lien, ou ajoute un ami par son pseudo.", "Start a voice room and send the link, or add a friend by handle."))
                .font(.ui(.subheadline))
                .foregroundColor(palette.textSecondary)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
            CardButton(app.l10n.t("Lancer un salon vocal", "Start a voice room"), "waveform", .main, busy: launching) {
                launching = true
                voiceError = nil
                Task {
                    voiceError = await app.launchQuickVoice()
                    launching = false
                }
            }
            .accessibilityIdentifier("messages-voice")
            if let voiceError {
                Text(voiceError).font(.ui(.footnote)).foregroundColor(palette.dangerText).multilineTextAlignment(.center)
            }
            CardButton(app.l10n.t("Ajouter un ami", "Add a friend"), "person.badge.plus") { showAddFriend = true }
                .accessibilityIdentifier("messages-add")
        }
        .frame(maxWidth: .infinity)
        .padding(.top, 48)
    }

    private func consumePendingDirectNavigation() {
        if case .direct = app.pendingChatNavigation, let dest = app.pendingChatNavigation {
            app.prehydrateChat(dest)
            activeChat = dest
            app.pendingChatNavigation = nil
        }
    }

    // MARK: - Preview Resolution

    private struct ResolvedPreview {
        let prefix: String?
        let prefixColor: Color?
        let symbol: String?
        let symbolColor: Color?
        let body: String
        let bodyColor: Color
        let isItalic: Bool

        init(
            prefix: String? = nil,
            prefixColor: Color? = nil,
            symbol: String? = nil,
            symbolColor: Color? = nil,
            body: String,
            bodyColor: Color,
            isItalic: Bool = false
        ) {
            self.prefix = prefix
            self.prefixColor = prefixColor
            self.symbol = symbol
            self.symbolColor = symbolColor
            self.body = body
            self.bodyColor = bodyColor
            self.isItalic = isItalic
        }
    }

    private func resolvedPreview(
        id: String,
        isGroup: Bool,
        serverPreview: LastNotePreview?,
        fallbackSubtitle: String,
        fallbackAccent: Bool
    ) -> ResolvedPreview {
        // 1. Live typing indicator
        if let typers = app.typingByTarget[id], !typers.isEmpty {
            let line: String
            if isGroup {
                line = "\(typers[0]) \(app.l10n.t("écrit…", "is typing…"))"
            } else {
                line = app.l10n.t("écrit…", "typing…")
            }
            return ResolvedPreview(body: line, bodyColor: readableAccentText)
        }

        // 2. Unsent local draft
        if let rawDraft = app.draftByTarget["dm:\(id)"]?.trimmingCharacters(in: .whitespacesAndNewlines), !rawDraft.isEmpty {
            let oneLine = rawDraft.replacingOccurrences(of: "\n", with: " ")
            return ResolvedPreview(
                prefix: app.l10n.t("Brouillon : ", "Draft: "),
                prefixColor: palette.dangerText,
                body: oneLine,
                bodyColor: palette.textSecondary
            )
        }

        // 3. Active DM/group voice call
        if app.activeDMCalls[id]?.isEmpty == false {
            return ResolvedPreview(
                symbol: "phone.fill",
                symbolColor: palette.success,
                body: app.l10n.t("Appel en cours", "Call in progress"),
                bodyColor: palette.success
            )
        }

        // 4. Single source of truth: `lastPreview` (maintained atomically by AppModel across welcome, note, edit, delete, page)
        if let server = serverPreview {
            return previewForServerSummary(id: id, preview: server, isGroup: isGroup)
        }

        // 5. Fallback (mood / voice room / group members)
        return ResolvedPreview(
            body: fallbackSubtitle,
            bodyColor: fallbackAccent ? palette.success : palette.textMuted
        )
    }

    private func previewForServerSummary(id: String, preview: LastNotePreview, isGroup: Bool) -> ResolvedPreview {
        let isMine = preview.from == app.myAccountID
        let authorLabel: String = {
            if preview.from == "deleted" { return app.l10n.t("Compte supprimé", "Deleted account") }
            if let name = preview.fromName, !name.isEmpty { return name }
            return app.memberName(for: preview.from)
        }()
        let kind = preview.kind ?? "text"
        let prefix: String? = if kind == "system" || kind == "call" || kind == "call_missed" {
            nil
        } else if isMine && kind != "pin" {
            app.l10n.t("Toi : ", "You: ")
        } else if isGroup && !authorLabel.isEmpty {
            app.l10n.t("\(authorLabel) : ", "\(authorLabel): ")
        } else {
            nil
        }

        if preview.e2ee != nil || kind == "e2ee" {
            let iv = (preview.e2ee?["iv_b64"]?.value as? String) ?? ""
            if let dec = app.decryptedLastPreviews[id], dec.noteID == preview.id, (iv.isEmpty || dec.iv == iv) {
                if dec.kind == "gif" {
                    return ResolvedPreview(prefix: prefix, prefixColor: palette.textSecondary, symbol: "sparkles.rectangle.stack", symbolColor: palette.textSecondary, body: "GIF", bodyColor: palette.textSecondary)
                }
                if !dec.text.isEmpty {
                    return ResolvedPreview(prefix: prefix, prefixColor: palette.textSecondary, body: dec.text, bodyColor: palette.textSecondary)
                }
                if let k = dec.kind, k != "text" {
                    let meta = previewKindMeta(k, count: dec.fileCount ?? 1)
                    return ResolvedPreview(prefix: prefix, prefixColor: palette.textSecondary, symbol: meta.symbol, symbolColor: palette.textSecondary, body: meta.label, bodyColor: palette.textSecondary)
                }
            }
            return ResolvedPreview(prefix: prefix, prefixColor: palette.textSecondary, symbol: "lock.fill", symbolColor: palette.textMuted, body: app.l10n.t("Message chiffré", "Encrypted message"), bodyColor: palette.textMuted, isItalic: true)
        }

        switch kind {
        case "wizz":
            return ResolvedPreview(prefix: prefix, prefixColor: palette.textSecondary, symbol: "bolt.fill", symbolColor: palette.warning, body: "Wizz", bodyColor: palette.textSecondary)
        case "sound":
            let suffix = preview.text.isEmpty ? app.l10n.t("Son", "Sound") : preview.text
            return ResolvedPreview(prefix: prefix, prefixColor: palette.textSecondary, symbol: "speaker.wave.2.fill", symbolColor: palette.textSecondary, body: suffix, bodyColor: palette.textSecondary)
        case "call":
            return ResolvedPreview(symbol: "phone.fill", symbolColor: palette.textSecondary, body: app.l10n.t("Appel vocal", "Voice call"), bodyColor: palette.textSecondary)
        case "call_missed":
            return ResolvedPreview(symbol: "phone.down.fill", symbolColor: palette.dangerText, body: app.l10n.t("Appel manqué", "Missed call"), bodyColor: palette.dangerText)
        case "pin":
            return ResolvedPreview(prefix: prefix, prefixColor: palette.textSecondary, symbol: "pin.fill", symbolColor: palette.textMuted, body: app.l10n.t("a épinglé un message", "Pinned a message"), bodyColor: palette.textMuted, isItalic: true)
        case "gif":
            return ResolvedPreview(prefix: prefix, prefixColor: palette.textSecondary, symbol: "sparkles.rectangle.stack", symbolColor: palette.textSecondary, body: "GIF", bodyColor: palette.textSecondary)
        case "image", "video", "audio", "file":
            let meta = previewKindMeta(kind, count: preview.fileCount ?? 1)
            return ResolvedPreview(prefix: prefix, prefixColor: palette.textSecondary, symbol: meta.symbol, symbolColor: palette.textSecondary, body: meta.label, bodyColor: palette.textSecondary)
        default:
            return ResolvedPreview(prefix: prefix, prefixColor: palette.textSecondary, body: preview.text, bodyColor: palette.textSecondary)
        }
    }

    private func previewKindMeta(_ kind: String, count: Int) -> (symbol: String, label: String) {
        let symbol: String
        let base: String
        switch kind {
        case "image":
            symbol = "photo"
            base = app.l10n.t("Photo", "Photo")
        case "video":
            symbol = "film"
            base = app.l10n.t("Vidéo", "Video")
        case "audio":
            symbol = "waveform"
            base = app.l10n.t("Audio", "Audio")
        default:
            symbol = "doc"
            base = app.l10n.t("Fichier", "File")
        }
        return (symbol, count > 1 ? "\(base) (\(count))" : base)
    }

    // MARK: - Conversation Rows (Full-width, 52 pt avatar, 100% opacity, clean mobile row geometry)

    private func groupRow(_ group: GroupChat) -> some View {
        let pinned = app.isDmPinned(group.id)
        let muted = app.isDmMuted(group.id)
        let lastAt = effectiveLastAt(id: group.id, serverLastAt: group.lastAt)
        let timeLabel = Self.formatConversationTime(lastAt, locale: activeLocale)
        let preview = resolvedPreview(
            id: group.id,
            isGroup: true,
            serverPreview: group.lastPreview,
            fallbackSubtitle: "\(group.people.count) \(app.l10n.members.lowercased())",
            fallbackAccent: false
        )
        let hasUnread = group.unread > 0
        let inCall = app.activeDMCalls[group.id]?.isEmpty == false

        return Button {
            let dest = ChatDestination.direct(targetID: group.id, title: group.displayTitle, isGroup: true)
            app.prehydrateChat(dest)
            activeChat = dest
        } label: {
            HStack(spacing: 12) {
                ZStack(alignment: .bottomTrailing) {
                    RooftopAvatarView(name: group.displayTitle, avatarID: group.icon, isHome: true, size: 52)
                    Image(systemName: "person.2.fill")
                        .font(.icon(size: 8, weight: .bold))
                        .foregroundColor(palette.textPrimary)
                        .frame(width: 18, height: 18)
                        .background(palette.surfaceHighlight, in: Circle())
                        .overlay(Circle().stroke(palette.bg, lineWidth: 2))
                        .offset(x: 2, y: 2)
                        .accessibilityHidden(true)
                }

                VStack(alignment: .leading, spacing: 4) {
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Text(group.displayTitle)
                            .font(.ui(.body, hasUnread && !muted ? .semibold : .medium))
                            .foregroundColor(palette.textPrimary)
                            .lineLimit(1)
                        if app.dmE2eeTargets.contains(group.id) {
                            Image(systemName: "lock.shield.fill")
                                .font(.icon(size: 11))
                                .foregroundColor(palette.success)
                                .accessibilityLabel(app.l10n.t("Chiffrement", "Encryption"))
                        }
                        Spacer(minLength: 4)
                        if !timeLabel.isEmpty {
                            Text(timeLabel)
                                .font(.ui(.caption, hasUnread && !muted ? .semibold : .regular))
                                .foregroundColor(hasUnread && !muted ? readableAccentText : palette.textMuted)
                                .lineLimit(1)
                                .layoutPriority(1)
                        }
                    }

                    HStack(alignment: .center, spacing: 6) {
                        previewTextView(preview, hasUnread: hasUnread, muted: muted)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        trailingStatusIcons(inCall: inCall, muted: muted, pinned: pinned, unread: group.unread)
                    }
                }
            }
            .padding(.vertical, 4)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .listRowInsets(EdgeInsets(top: 6, leading: 16, bottom: 6, trailing: 16))
        .listRowBackground(pinned ? palette.surface.opacity(0.55) : Color.clear)
        .alignmentGuide(.listRowSeparatorLeading) { _ in 64 }
        .swipeActions(edge: .leading, allowsFullSwipe: true) {
            Button {
                app.toggleDmPin(group.id)
            } label: {
                Label(pinned ? app.l10n.unpin : app.l10n.pin, systemImage: pinned ? "pin.slash.fill" : "pin.fill")
            }
            .tint(palette.accent)

            Button {
                app.toggleDmRead(group.id)
            } label: {
                Label(
                    hasUnread ? app.l10n.t("Lu", "Read") : app.l10n.t("Non lu", "Unread"),
                    systemImage: hasUnread ? "envelope.open.fill" : "envelope.badge.fill"
                )
            }
            .tint(.blue)
        }
        .swipeActions(edge: .trailing, allowsFullSwipe: false) {
            Button {
                app.toggleDmMute(group.id)
            } label: {
                Label(
                    muted ? app.l10n.t("Réactiver", "Unmute") : app.l10n.t("Muet", "Mute"),
                    systemImage: muted ? "bell.fill" : "bell.slash.fill"
                )
            }
            .tint(palette.warning)
        }
        .contextMenu {
            Button {
                app.toggleDmPin(group.id)
            } label: {
                Label(pinned ? app.l10n.unpin : app.l10n.pin, systemImage: pinned ? "pin.slash" : "pin")
            }
            Button {
                app.toggleDmMute(group.id)
            } label: {
                Label(muted ? app.l10n.t("Réactiver les notifications", "Unmute") : app.l10n.t("Mettre en sourdine", "Mute"), systemImage: muted ? "bell" : "bell.slash")
            }
            Button {
                app.toggleDmRead(group.id)
            } label: {
                Label(hasUnread ? app.l10n.t("Marquer comme lu", "Mark as read") : app.l10n.t("Marquer comme non lu", "Mark as unread"), systemImage: hasUnread ? "envelope.open" : "envelope.badge")
            }
            Button {
                info = ConversationInfoTarget(destination: .direct(targetID: group.id, title: group.displayTitle, isGroup: true))
            } label: {
                Label(app.l10n.t("Infos du groupe", "Group info"), systemImage: "info.circle")
            }
            Divider()
            Button(role: .destructive) {
                info = ConversationInfoTarget(destination: .direct(targetID: group.id, title: group.displayTitle, isGroup: true), step: .leave)
            } label: {
                Label(app.l10n.t("Quitter le groupe", "Leave group"), systemImage: "rectangle.portrait.and.arrow.right")
            }
        }
    }

    private func friendRow(_ friend: Person) -> some View {
        let pinned = app.isDmPinned(friend.id)
        let muted = app.isDmMuted(friend.id)
        let lastAt = effectiveLastAt(id: friend.id, serverLastAt: friend.lastAt)
        let timeLabel = Self.formatConversationTime(lastAt, locale: activeLocale)
        let fallback = friendPresenceSubtitle(friend)
        let preview = resolvedPreview(
            id: friend.id,
            isGroup: false,
            serverPreview: friend.lastPreview,
            fallbackSubtitle: fallback.text,
            fallbackAccent: fallback.isVoice
        )
        let hasUnread = friend.unread > 0
        let inCall = app.activeDMCalls[friend.id]?.isEmpty == false

        return Button {
            let dest = ChatDestination.direct(targetID: friend.id, title: friend.homeName, isGroup: false)
            app.prehydrateChat(dest)
            activeChat = dest
        } label: {
            HStack(spacing: 12) {
                RooftopAvatarView(
                    name: friend.name,
                    avatarID: friend.avatar,
                    isHome: true,
                    colorHex: friend.color,
                    size: 52,
                    status: friend.effectiveStatus,
                    isOfficial: friend.official == true || friend.id == RooftopConfig.supportBotID
                )

                VStack(alignment: .leading, spacing: 4) {
                    HStack(alignment: .firstTextBaseline, spacing: 5) {
                        Text(friend.homeName)
                            .font(.ui(.body, hasUnread && !muted ? .semibold : .medium))
                            .foregroundColor(palette.textPrimary)
                            .lineLimit(1)
                        if app.dmE2eeTargets.contains(friend.id) {
                            Image(systemName: "lock.shield.fill")
                                .font(.icon(size: 11))
                                .foregroundColor(palette.success)
                                .accessibilityLabel(app.l10n.t("Chiffrement", "Encryption"))
                        }
                        MemberBadgesRow(
                            rooftopTeam: friend.rooftopTeam == true,
                            official: friend.official == true,
                            early26: friend.early26 == true,
                            o4b: friend.o4b == true,
                            werewolf: friend.werewolf == true
                        )
                        Spacer(minLength: 4)
                        if !timeLabel.isEmpty {
                            Text(timeLabel)
                                .font(.ui(.caption, hasUnread && !muted ? .semibold : .regular))
                                .foregroundColor(hasUnread && !muted ? readableAccentText : palette.textMuted)
                                .lineLimit(1)
                                .layoutPriority(1)
                        }
                    }

                    HStack(alignment: .center, spacing: 6) {
                        previewTextView(preview, hasUnread: hasUnread, muted: muted)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        trailingStatusIcons(inCall: inCall, muted: muted, pinned: pinned, unread: friend.unread)
                    }
                }
            }
            .padding(.vertical, 4)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .listRowInsets(EdgeInsets(top: 6, leading: 16, bottom: 6, trailing: 16))
        .listRowBackground(pinned ? palette.surface.opacity(0.55) : Color.clear)
        .alignmentGuide(.listRowSeparatorLeading) { _ in 64 }
        .swipeActions(edge: .leading, allowsFullSwipe: true) {
            Button {
                app.toggleDmPin(friend.id)
            } label: {
                Label(pinned ? app.l10n.unpin : app.l10n.pin, systemImage: pinned ? "pin.slash.fill" : "pin.fill")
            }
            .tint(palette.accent)

            Button {
                app.toggleDmRead(friend.id)
            } label: {
                Label(
                    hasUnread ? app.l10n.t("Lu", "Read") : app.l10n.t("Non lu", "Unread"),
                    systemImage: hasUnread ? "envelope.open.fill" : "envelope.badge.fill"
                )
            }
            .tint(.blue)
        }
        .swipeActions(edge: .trailing, allowsFullSwipe: false) {
            Button {
                app.toggleDmMute(friend.id)
            } label: {
                Label(
                    muted ? app.l10n.t("Réactiver", "Unmute") : app.l10n.t("Muet", "Mute"),
                    systemImage: muted ? "bell.fill" : "bell.slash.fill"
                )
            }
            .tint(palette.warning)
        }
        .contextMenu {
            Button {
                app.toggleDmPin(friend.id)
            } label: {
                Label(pinned ? app.l10n.unpin : app.l10n.pin, systemImage: pinned ? "pin.slash" : "pin")
            }
            Button {
                app.toggleDmMute(friend.id)
            } label: {
                Label(muted ? app.l10n.t("Réactiver les notifications", "Unmute") : app.l10n.t("Mettre en sourdine", "Mute"), systemImage: muted ? "bell" : "bell.slash")
            }
            Button {
                app.toggleDmRead(friend.id)
            } label: {
                Label(hasUnread ? app.l10n.t("Marquer comme lu", "Mark as read") : app.l10n.t("Marquer comme non lu", "Mark as unread"), systemImage: hasUnread ? "envelope.open" : "envelope.badge")
            }
            if friend.id != RooftopConfig.supportBotID {
                Button {
                    card = PersonCardTarget(friend)
                } label: {
                    Label(app.l10n.t("Voir le profil", "View profile"), systemImage: "person.circle")
                }
                Divider()
                Button(role: .destructive) {
                    card = PersonCardTarget(friend, step: .remove)
                } label: {
                    Label(app.l10n.t("Retirer des amis", "Remove friend"), systemImage: "person.badge.minus")
                }
                Button(role: .destructive) {
                    card = PersonCardTarget(friend, step: .block)
                } label: {
                    Label(app.l10n.block, systemImage: "nosign")
                }
            }
        }
    }

    private func friendPresenceSubtitle(_ friend: Person) -> (text: String, isVoice: Bool) {
        if app.activeDMCalls[friend.id]?.isEmpty == false {
            return (app.l10n.t("Appel en cours", "Call in progress"), true)
        }
        if let mood = friend.mood, !mood.isEmpty {
            return ("\(friend.moodEmoji ?? "") \(mood)".trimmingCharacters(in: .whitespaces), false)
        }
        if let w = friend.whereInfo, friend.online {
            return (w.room.map { "\(w.server) · \($0)" } ?? w.server, w.room != nil)
        }
        return (app.l10n.word(of: friend.effectiveStatus), false)
    }

    /// Presence-focused directory row for the Friends tab (preserves mood & voice room instead of overwriting with last message).
    private func friendPresenceRow(_ friend: Person) -> some View {
        let subtitle = friendPresenceSubtitle(friend)
        let muted = app.isDmMuted(friend.id)
        return Button {
            let dest = ChatDestination.direct(targetID: friend.id, title: friend.homeName, isGroup: false)
            app.prehydrateChat(dest)
            activeChat = dest
        } label: {
            HStack(spacing: 12) {
                RooftopAvatarView(
                    name: friend.name,
                    avatarID: friend.avatar,
                    isHome: true,
                    colorHex: friend.color,
                    size: 46,
                    status: friend.effectiveStatus,
                    isOfficial: friend.official == true || friend.id == RooftopConfig.supportBotID
                )
                VStack(alignment: .leading, spacing: 3) {
                    HStack(spacing: 6) {
                        Text(friend.homeName)
                            .font(.ui(.body, .medium))
                            .foregroundColor(palette.textPrimary)
                            .lineLimit(1)
                        MemberBadgesRow(
                            rooftopTeam: friend.rooftopTeam == true,
                            official: friend.official == true,
                            early26: friend.early26 == true,
                            o4b: friend.o4b == true,
                            werewolf: friend.werewolf == true
                        )
                    }
                    Text(subtitle.text)
                        .font(.ui(.subheadline))
                        .foregroundColor(subtitle.isVoice ? palette.success : palette.textMuted)
                        .lineLimit(1)
                }
                Spacer(minLength: 4)
                if friend.unread > 0 {
                    unreadBadge(friend.unread, muted: muted)
                }
            }
            .padding(.vertical, 3)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .listRowInsets(EdgeInsets(top: 6, leading: 16, bottom: 6, trailing: 16))
        .listRowBackground(Color.clear)
        .alignmentGuide(.listRowSeparatorLeading) { _ in 58 }
        .contextMenu {
            if friend.id != RooftopConfig.supportBotID {
                Button { card = PersonCardTarget(friend) } label: {
                    Label(app.l10n.t("Voir le profil", "View profile"), systemImage: "person.circle")
                }
                Divider()
                Button(role: .destructive) { card = PersonCardTarget(friend, step: .remove) } label: {
                    Label(app.l10n.t("Retirer des amis", "Remove friend"), systemImage: "person.badge.minus")
                }
                Button(role: .destructive) { card = PersonCardTarget(friend, step: .block) } label: {
                    Label(app.l10n.block, systemImage: "nosign")
                }
            }
        }
    }

    @ViewBuilder
    private func previewTextView(_ preview: ResolvedPreview, hasUnread: Bool, muted: Bool) -> some View {
        let activeUnread = hasUnread && !muted
        let resolvedBodyColor: Color = if muted {
            palette.textMuted
        } else if activeUnread && preview.bodyColor == palette.textSecondary {
            palette.textPrimary
        } else {
            preview.bodyColor
        }
        let bodyFont: Font = preview.isItalic
            ? .ui(.subheadline).italic()
            : .ui(.subheadline, activeUnread ? .medium : .regular)
        let prefixPiece: Text? = if let prefix = preview.prefix, !prefix.isEmpty {
            Text(prefix)
                .font(.ui(.subheadline, .medium))
                .foregroundColor(muted ? palette.textMuted : (preview.prefixColor ?? palette.textSecondary))
        } else {
            nil
        }
        let symbolPiece: Text? = if let symbol = preview.symbol {
            Text(Image(systemName: symbol))
                .font(.icon(size: 12))
                .foregroundColor(muted ? palette.textMuted : (preview.symbolColor ?? resolvedBodyColor))
            + Text(" ")
        } else {
            nil
        }
        if !preview.body.isEmpty || symbolPiece != nil {
            let bodyText = Text(preview.body).font(bodyFont).foregroundColor(resolvedBodyColor)
            let combined: Text = {
                switch (prefixPiece, symbolPiece) {
                case (let p?, let s?): return p + s + bodyText
                case (let p?, nil): return p + bodyText
                case (nil, let s?): return s + bodyText
                case (nil, nil): return bodyText
                }
            }()
            combined
                .lineLimit(1)
                .truncationMode(.tail)
        } else {
            Text(" ")
                .font(.ui(.subheadline))
                .accessibilityHidden(true)
        }
    }

    @ViewBuilder
    private func trailingStatusIcons(inCall: Bool, muted: Bool, pinned: Bool, unread: Int) -> some View {
        HStack(spacing: 6) {
            if inCall {
                Image(systemName: "phone.fill")
                    .font(.icon(size: 12))
                    .foregroundColor(palette.success)
                    .accessibilityLabel(app.l10n.t("Appel en cours", "Call in progress"))
            }
            if muted {
                Image(systemName: "bell.slash.fill")
                    .font(.icon(size: 11))
                    .foregroundColor(palette.textMuted)
                    .accessibilityLabel(app.l10n.t("En sourdine", "Muted"))
            }
            if pinned {
                Image(systemName: "pin.fill")
                    .font(.icon(size: 11))
                    .foregroundColor(palette.textMuted)
                    .accessibilityLabel(app.l10n.t("Épinglé", "Pinned"))
            }
            if unread > 0 {
                unreadBadge(unread, muted: muted)
            }
        }
    }

    private func unreadBadge(_ count: Int, muted: Bool = false) -> some View {
        Text(count > 99 ? "99+" : "\(count)")
            .font(.ui(.caption2, .bold))
            .foregroundColor(muted ? palette.textSecondary : .white)
            .padding(.horizontal, 7)
            .padding(.vertical, 2)
            .background(muted ? palette.surfaceHighlight : palette.accent, in: Capsule())
    }
}

private struct AddFriendSheet: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var username = ""

    var body: some View {
        NavigationStack {
            Form {
                Section(app.l10n.t("Pseudo ou lien Rooftop", "Username or Rooftop link")) {
                    HStack(spacing: 8) {
                        TextField("@pseudo", text: $username)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                        PasteButton(payloadType: String.self) { strings in
                            if let first = strings.first?.trimmingCharacters(in: .whitespacesAndNewlines), !first.isEmpty {
                                username = first
                            }
                        }
                        .labelStyle(.iconOnly)
                        .buttonBorderShape(.capsule)
                    }
                }
            }
            .navigationTitle(app.l10n.addFriend)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(app.l10n.cancel) { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(app.l10n.send) {
                        let clean = username.trimmingCharacters(in: .whitespacesAndNewlines).replacingOccurrences(of: "@", with: "")
                        app.homeSocket.addFriend(name: clean)
                        app.showToast(app.l10n.t("Demande envoyée", "Request sent"))
                        dismiss()
                    }
                    .disabled(username.trimmingCharacters(in: .whitespaces).isEmpty)
                }
            }
        }
    }
}

private struct CreateGroupSheet: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var name = ""
    @State private var selectedIDs: Set<String> = []

    var body: some View {
        NavigationStack {
            Form {
                Section(app.l10n.t("Nom du groupe (optionnel)", "Group name (optional)")) {
                    TextField(app.l10n.t("Mon groupe", "My group"), text: $name)
                }
                Section(app.l10n.friends) {
                    ForEach(app.friends.filter { $0.id != RooftopConfig.supportBotID }) { friend in
                        Button {
                            if selectedIDs.contains(friend.id) { selectedIDs.remove(friend.id) }
                            else if selectedIDs.count < 9 { selectedIDs.insert(friend.id) }
                        } label: {
                            HStack {
                                Text(friend.name)
                                Spacer()
                                if selectedIDs.contains(friend.id) {
                                    Image(systemName: "checkmark.circle.fill").foregroundColor(.accentColor)
                                }
                            }
                        }
                    }
                }
            }
            .navigationTitle(app.l10n.createGroup)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(app.l10n.cancel) { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(app.l10n.t("Créer", "Create")) {
                        let ids = Array(selectedIDs)
                        if let first = ids.first {
                            app.homeSocket.createGroup(with: first, add: Array(ids.dropFirst()), name: name.isEmpty ? nil : name)
                            dismiss()
                        }
                    }
                    .disabled(selectedIDs.isEmpty)
                }
            }
        }
    }
}
