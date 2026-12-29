import Foundation

/// What the home is made of.
struct HomeSources: Equatable {
    var slug = ""
    var server: ServerInfo?
    var channels: [Channel] = []
    var members: [Member] = []
    /// The rooms of that server that watch a video together.
    var watched: Set<String> = []
    var items: [CatchupChannelItem] = []
    var friends: [Person] = []
    var groups: [GroupChat] = []
    /// The server and the room one talks in.
    var voiceURL: String?
    var voiceRoom: String?
    /// They give their servers' addresses.
    var kept: [SavedCustomServer] = []
}

/// What the home shows of it.
struct HomeShown {
    /// The room of the big card.
    let hero: HomeRoom?
    let feed: HomeFeed

    init(_ from: HomeSources, base: (_ slug: String) -> String, handle: (Member) -> String?) {
        hero = HomeRoom.hero(HomeRoom.live(
            slug: from.slug, server: from.server, channels: from.channels, members: from.members, items: from.items, friends: from.friends, watched: from.watched, base: base, handle: handle
        ) { slug, room in room == from.voiceRoom && base(slug) == from.voiceURL })
        feed = HomeFeed(friends: from.friends, groups: from.groups, items: from.items)
    }
}

/// Works out what the home shows once for the same sources. Unchanged lists are the same memory: comparing them costs nothing.
final class HomeKept {
    private var last: (sources: HomeSources, shown: HomeShown)?

    func read(_ sources: HomeSources, make: (HomeSources) -> HomeShown) -> HomeShown {
        if let last, last.sources == sources { return last.shown }
        let shown = make(sources)
        last = (sources, shown)
        return shown
    }
}
