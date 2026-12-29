import UIKit

/// What one does from the home.
extension AppModel {
    /// Goes where a friend talks: in the app for a server it knows, in the browser for another.
    func joinFriend(_ friend: Person) {
        guard let there = friend.whereInfo else { return }
        guard let slug = HomeFeed.slug(at: there.base, frontURL: api.frontURL, spaces: spaces, kept: savedCustomServers) else {
            let base = there.base.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
            if let url = URL(string: "\(base)/join?lang=\(lang.rawValue)"), url.scheme == "https" { UIApplication.shared.open(url) }
            return
        }
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        guard let room = there.roomId, !room.isEmpty else {
            selectedTab = .servers
            return selectSpace(slug: slug)
        }
        joinVoice(slug: slug, serverName: there.server, channelID: room, label: there.room ?? there.server)
    }

    /// What the home is made of now.
    var homeSources: HomeSources {
        let on = voice.session.flatMap { $0.isHome ? nil : $0 }
        return HomeSources(
            slug: selectedSpaceSlug, server: serverConnected ? serverInfo : nil, channels: channels, members: members, watched: watching.rooms(on: activeServerURL), items: catchup.items,
            friends: friends, groups: groups, voiceURL: on?.serverURL, voiceRoom: on?.targetID, kept: savedCustomServers
        )
    }

    func homeShown(_ from: HomeSources) -> HomeShown {
        HomeShown(from, base: { self.spaceBaseURL(for: $0) }, handle: { PersonBlocks.handle(of: $0, on: self.activeServerURL) })
    }

    /// Says once what the home opened on. « j0 »: nothing to catch up on yet, and no friend.
    func countFeed() {
        let empty = catchup.items.isEmpty && !friends.contains { $0.official != true && $0.id != RooftopConfig.supportBotID }
        if empty && !homeConnected { return }
        let told = empty ? "j0" : "normal"
        if told != feedToldAs { api.countUse("ux_feed_loaded", detail: told) }
        feedToldAs = told
    }

    func joinHome(_ room: HomeRoom) {
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        joinVoice(slug: room.slug, serverName: room.server, channelID: room.id, label: room.name)
    }

    func call(_ friend: Person) {
        startDMCall(targetID: friend.id, title: friend.homeName)
        showVoiceStage = true
    }

    /// A room opened from the home on the server on screen; a voice room is then entered (`createRoom` in `src/app/shell/index.ts`). nil,
    /// or why it is not. `reuse`: an open room of that name is entered rather than doubled.
    func launchRoom(_ draft: RoomDraft, reuse: Bool = false) async -> String? {
        if reuse, let room = HomeRoom.reuse(draft.cleanName, channels, serverInfo) {
            api.countUse("feat_quick_launch", detail: "starter")
            joinVoice(slug: selectedSpaceSlug, serverName: serverInfo.name, channelID: room.id, label: room.name)
            return nil
        }
        let made = await makeRoom(draft)
        made.enter?()
        return made.why
    }

    /// The same, entered when one says so: the page of the call cannot open over a window that is still closing.
    func makeRoom(_ draft: RoomDraft) async -> (why: String?, enter: (() -> Void)?) {
        api.countUse("feat_quick_launch", detail: "starter")
        let (slug, base) = (selectedSpaceSlug, activeServerURL)
        let before = Set(channels.map(\.id))
        let during = voice.session?.startedAt
        if let why = await create(draft) { return (why, nil) }
        guard draft.kind == .voice, base == activeServerURL, let room = draft.made(in: channels, before: before) else { return (nil, nil) }
        return (nil, { [weak self] in
            // A call answered meanwhile is not left for it: the room is there, in the list.
            guard let self, base == self.activeServerURL, self.voice.session?.startedAt == during else { return }
            self.joinVoice(slug: slug, serverName: self.serverInfo.name, channelID: room.id, label: room.name)
        })
    }
}

extension String {
    /// The holes of a text (`{0}`, `{1}`), filled in their order.
    func filled(_ values: String...) -> String {
        values.enumerated().reduce(self) { $0.replacingOccurrences(of: "{\($1.offset)}", with: $1.element) }
    }
}
