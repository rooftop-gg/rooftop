import Foundation

/// Filter pills at the top of the share destination picker.
enum SendFilter: Hashable {
    case all
    case direct
    case server(String)
}

/// A place « Send to… » offers for sharing from another app (DM, group, or text channel on any server).
struct SendPlace: Identifiable, Equatable {
    let destination: ChatDestination
    let name: String
    let sub: String
    var serverSlug: String?
    var searchTerms: [String] = []
    var friend: Person?
    var group = false
    var groupIcon: String?
    var encrypted = false
    var lastAt: Int64 = 0
    var unread: Int = 0
    var position: Int = 0
    var id: String { destination.id }

    /// Case-, diacritic-, and prefix-insensitive (`#`, `@`) multi-token search across name, server, handle, and members.
    func matches(_ words: String) -> Bool {
        matchRank(for: words) != nil
    }

    /// Lower score = stronger match (`0` exact name, `1` name prefix, `2` word prefix, `3` name contains, `4` metadata/multi-token).
    func matchRank(for rawQuery: String) -> Int? {
        let tokens = Self.queryTokens(rawQuery)
        guard !tokens.isEmpty else { return 0 }

        let foldedName = Self.fold(name)
        let foldedSub = Self.fold(sub)
        let haystack = ([foldedName, foldedSub] + searchTerms.map(Self.fold)).filter { !$0.isEmpty }

        for token in tokens {
            guard haystack.contains(where: { $0.contains(token) }) else { return nil }
        }

        let joined = tokens.joined(separator: " ")
        if foldedName == joined { return 0 }
        if foldedName.hasPrefix(joined) { return 1 }
        if foldedName.split(whereSeparator: { !$0.isLetter && !$0.isNumber }).contains(where: { $0.hasPrefix(joined) }) {
            return 2
        }
        if foldedName.contains(joined) { return 3 }
        return 4
    }

    static func queryTokens(_ raw: String) -> [String] {
        raw.trimmingCharacters(in: .whitespacesAndNewlines)
            .split(whereSeparator: { $0.isWhitespace })
            .map { token -> String in
                var s = String(token)
                while s.hasPrefix("#") || s.hasPrefix("@") {
                    s.removeFirst()
                }
                return fold(s)
            }
            .filter { !$0.isEmpty }
    }

    static func fold(_ text: String) -> String {
        text.folding(options: [.diacriticInsensitive, .caseInsensitive], locale: .current).lowercased()
    }

    /// Filters and ranks destinations consistently across iOS and Android:
    /// - With a query: searches globally across all DMs, groups, and channels on every server, ranked by relevance then recency.
    /// - Without a query: honors the selected filter pill (`all` = unified recents, `direct` = people & groups, `server` = server channels).
    static func filtered(_ places: [SendPlace], query: String, filter: SendFilter) -> [SendPlace] {
        let tokens = queryTokens(query)
        if !tokens.isEmpty {
            return places
                .compactMap { place -> (SendPlace, Int)? in
                    guard let rank = place.matchRank(for: query) else { return nil }
                    return (place, rank)
                }
                .sorted { lhs, rhs in
                    if lhs.1 != rhs.1 { return lhs.1 < rhs.1 }
                    if lhs.0.lastAt != rhs.0.lastAt { return lhs.0.lastAt > rhs.0.lastAt }
                    if lhs.0.unread != rhs.0.unread { return lhs.0.unread > rhs.0.unread }
                    return lhs.0.name.localizedCaseInsensitiveCompare(rhs.0.name) == .orderedAscending
                }
                .map(\.0)
        }

        switch filter {
        case .all:
            return places.sorted { lhs, rhs in
                if lhs.lastAt != rhs.lastAt { return lhs.lastAt > rhs.lastAt }
                if (lhs.unread > 0) != (rhs.unread > 0) { return lhs.unread > rhs.unread }
                let lhsDirect = lhs.serverSlug == nil
                let rhsDirect = rhs.serverSlug == nil
                if lhsDirect != rhsDirect { return lhsDirect }
                return lhs.name.localizedCaseInsensitiveCompare(rhs.name) == .orderedAscending
            }
        case .direct:
            return places
                .filter { $0.serverSlug == nil }
                .sorted { lhs, rhs in
                    if lhs.lastAt != rhs.lastAt { return lhs.lastAt > rhs.lastAt }
                    let lhsOnline = lhs.friend?.online == true
                    let rhsOnline = rhs.friend?.online == true
                    if lhsOnline != rhsOnline { return lhsOnline }
                    return lhs.name.localizedCaseInsensitiveCompare(rhs.name) == .orderedAscending
                }
        case .server(let slug):
            return places
                .filter { $0.serverSlug?.caseInsensitiveCompare(slug) == .orderedSame }
                .sorted { lhs, rhs in
                    if lhs.position != rhs.position { return lhs.position < rhs.position }
                    if lhs.lastAt != rhs.lastAt { return lhs.lastAt > rhs.lastAt }
                    return lhs.name.localizedCaseInsensitiveCompare(rhs.name) == .orderedAscending
                }
        }
    }
}

extension Channel {
    /// Whether one may write in it. A server of before does not say: a room to read alone is not listed.
    func takes(files: Bool) -> Bool {
        isText && (caps?.write ?? (readonly != true)) && (!files || caps?.attachFiles ?? true)
    }
}

extension AppModel {
    /// Preloads cached channel lists across every space once when the Share sheet opens so cross-server search is instant.
    func cachedChannelsBySpace() -> [String: [Channel]] {
        var out: [String: [Channel]] = [:]
        let activeNorm = LocalCacheStore.normalizeServerURL(activeServerURL)
        for space in orderedSpaces {
            let base = spaceBaseURL(for: space.slug)
            let norm = LocalCacheStore.normalizeServerURL(base)
            if norm == activeNorm, !channels.isEmpty {
                out[space.slug.lowercased()] = channels
            } else if let ram = snapshots[base]?.channels, !ram.isEmpty {
                out[space.slug.lowercased()] = ram
            } else if let disk = localCache?.loadSpace(serverURL: base)?.channels, !disk.isEmpty {
                out[space.slug.lowercased()] = disk
            }
        }
        return out
    }

    /// Every place one can send to: friends, groups, and text channels across ALL joined servers,
    /// ranked by unified recency (messages + previous shares).
    func sendPlaces(files: Bool, cachedSpaces: [String: [Channel]]? = nil) -> [SendPlace] {
        let sent = store.sentPlaces
        let dmSubtitle = l10n.t("Message privé", "Direct message")
        let groupSubtitle = l10n.t("Groupe", "Group")

        var out: [SendPlace] = []

        for person in friends where person.official != true {
            let shown = (person.displayName?.trimmingCharacters(in: .whitespacesAndNewlines)).flatMap { $0.isEmpty ? nil : $0 } ?? person.name
            let dest = ChatDestination.direct(targetID: person.id, title: shown, isGroup: false)
            let sub = shown.caseInsensitiveCompare(person.name) == .orderedSame ? dmSubtitle : "@\(person.name)"
            let msgLastAt = dmMessages[person.id]?.last?.at ?? 0
            let lastAt = max(person.lastAt, max(msgLastAt, sent[dest.id] ?? 0))
            out.append(SendPlace(
                destination: dest,
                name: shown,
                sub: sub,
                serverSlug: nil,
                searchTerms: [person.name, "@\(person.name)", dmSubtitle],
                friend: person,
                encrypted: isDmE2eeEnabled(person.id),
                lastAt: lastAt,
                unread: person.unread
            ))
        }

        for grp in groups {
            let title = grp.displayTitle
            let dest = ChatDestination.direct(targetID: grp.id, title: title, isGroup: true)
            let memberNames = grp.people.filter { $0.id != myAccountID }.map(\.name)
            let sub = memberNames.isEmpty ? groupSubtitle : memberNames.prefix(3).joined(separator: ", ")
            let msgLastAt = dmMessages[grp.id]?.last?.at ?? 0
            let lastAt = max(grp.lastAt, max(msgLastAt, sent[dest.id] ?? 0))
            out.append(SendPlace(
                destination: dest,
                name: title,
                sub: sub,
                serverSlug: nil,
                searchTerms: [grp.name, groupSubtitle] + memberNames,
                group: true,
                groupIcon: grp.icon,
                encrypted: isDmE2eeEnabled(grp.id),
                lastAt: lastAt,
                unread: grp.unread
            ))
        }

        // Index catchup recency & unread counts by (lowercased slug, textChannelId).
        var catchupByKey: [String: CatchupChannelItem] = [:]
        for item in catchup.items {
            let chID = item.textChannelId.isEmpty ? item.channelId : item.textChannelId
            guard !item.serverSlug.isEmpty, !chID.isEmpty else { continue }
            catchupByKey["\(item.serverSlug.lowercased()):\(chID)"] = item
        }

        let spaceChannels = cachedSpaces ?? cachedChannelsBySpace()
        let activeNorm = LocalCacheStore.normalizeServerURL(activeServerURL)
        var seenChannelKeys: Set<String> = []

        for space in orderedSpaces {
            let slugLower = space.slug.lowercased()
            let base = spaceBaseURL(for: space.slug)
            let normBase = LocalCacheStore.normalizeServerURL(base)
            let list: [Channel] = (normBase == activeNorm && !channels.isEmpty) ? channels : (spaceChannels[slugLower] ?? [])
            for ch in list where ch.takes(files: files) {
                let dedup = "\(slugLower):\(ch.id)"
                guard seenChannelKeys.insert(dedup).inserted else { continue }
                let dest = ChatDestination.channel(serverURL: base, channelID: ch.id, title: "#\(ch.name)")
                let catchItem = catchupByKey[dedup]
                let localLastAt = (normBase == activeNorm ? channelMessages[ch.id]?.last?.at : nil) ?? 0
                let lastAt = max(catchItem?.lastAt ?? 0, max(localLastAt, sent[dest.id] ?? 0))
                let encrypted = ch.encrypted == true || (normBase == activeNorm && isChannelEncrypted(ch.id))
                out.append(SendPlace(
                    destination: dest,
                    name: ch.name,
                    sub: space.name,
                    serverSlug: slugLower,
                    searchTerms: ["#\(ch.name)", space.name, space.slug, ch.topic ?? ""],
                    encrypted: encrypted,
                    lastAt: lastAt,
                    unread: catchItem?.unread ?? 0,
                    position: ch.position
                ))
            }
        }

        // Also include recent text channels from catchup on spaces that have not been opened on this device yet.
        for item in catchup.items {
            guard item.channelKind == "text" || !item.textChannelId.isEmpty else { continue }
            let slugLower = item.serverSlug.lowercased()
            let chID = item.textChannelId.isEmpty ? item.channelId : item.textChannelId
            guard !slugLower.isEmpty, !chID.isEmpty else { continue }
            let dedup = "\(slugLower):\(chID)"
            guard seenChannelKeys.insert(dedup).inserted else { continue }
            let base = spaceBaseURL(for: item.serverSlug)
            let dest = ChatDestination.channel(serverURL: base, channelID: chID, title: "#\(item.channelName)")
            let lastAt = max(item.lastAt, sent[dest.id] ?? 0)
            out.append(SendPlace(
                destination: dest,
                name: item.channelName,
                sub: item.serverName,
                serverSlug: slugLower,
                searchTerms: ["#\(item.channelName)", item.serverName, item.serverSlug],
                encrypted: false,
                lastAt: lastAt,
                unread: item.unread,
                position: 1000
            ))
        }

        return SendPlace.filtered(out, query: "", filter: .all)
    }

    /// Ensures the destination's server connection (and upload token when sending files) is live before sending.
    func ensureConnectedForSend(destination: ChatDestination, serverSlug: String?, needsUpload: Bool) async -> Bool {
        switch destination {
        case .direct:
            let ready = { [self] in
                homeConnected && (!needsUpload || !(homeUploadToken ?? "").isEmpty)
            }
            if ready() { return true }
            for _ in 0..<50 {
                try? await Task.sleep(for: .milliseconds(100))
                if ready() { return true }
            }
            return ready()
        case .channel(let serverURL, let channelID, _):
            let ready = { [self] in
                isWelcomed(serverURL: serverURL)
                    && channels.contains(where: { $0.id == channelID })
                    && (!needsUpload || !(serverUploadToken ?? "").isEmpty)
            }
            if ready() { return true }
            if let slug = serverSlug ?? orderedSpaces.first(where: {
                LocalCacheStore.normalizeServerURL(spaceBaseURL(for: $0.slug)) == LocalCacheStore.normalizeServerURL(serverURL)
            })?.slug {
                selectSpace(slug: slug)
            }
            for _ in 0..<80 {
                try? await Task.sleep(for: .milliseconds(100))
                if ready() { return true }
            }
            return ready()
        }
    }
}
