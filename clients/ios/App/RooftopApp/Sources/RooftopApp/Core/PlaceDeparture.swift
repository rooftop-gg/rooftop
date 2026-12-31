import Foundation

/// When the server on screen is not one's own any more, and which one shows instead.
enum PlaceDeparture {
    /// One's servers, as the home last told them.
    struct Mine {
        let spaces: [SpaceEntry]
        let hubLeft: Bool

        func has(_ slug: String) -> Bool {
            PlaceDeparture.isHub(slug) ? !hubLeft : spaces.contains { PlaceDeparture.same($0.slug, slug) }
        }

        /// One's own, not a server one only talked in: those leave the list by themselves.
        func owns(_ slug: String) -> Bool {
            PlaceDeparture.isHub(slug) ? !hubLeft : spaces.contains { PlaceDeparture.same($0.slug, slug) && $0.kind == "mine" }
        }
    }

    /// A server opened by hand.
    struct Opening {
        let slug: String
        let at: Date
        /// Whether the home had told one's servers by then.
        let homeHeard: Bool

        /// Too fresh for a list to say anything of it: that list may be older than the tap.
        func isFresh(_ slug: String, now: Date = Date()) -> Bool {
            PlaceDeparture.same(self.slug, slug) && (!homeHeard || now.timeIntervalSince(at) < 10)
        }
    }

    struct Screen {
        let slug: String
        /// Added by its address: the home knows nothing of it.
        var isCustom = false
        var opening: Opening?
        /// A room of it is about to open, or its voice to begin.
        var isAwaited = false
        var inCall = false
    }

    /// Whether the list the home just told says that the server on screen was left. Any doubt keeps it.
    static func isLeft(_ screen: Screen, before: Mine, now: Mine, at: Date = Date()) -> Bool {
        guard !screen.slug.isEmpty, !screen.isCustom, !screen.isAwaited, !screen.inCall,
              screen.opening?.isFresh(screen.slug, now: at) != true else { return false }
        return before.owns(screen.slug) && !now.has(screen.slug)
    }

    /// The server that shows when none was asked for: Rooftop's own unless one left it, then the first of the list.
    static func next(_ slugs: [String], hubLeft: Bool, besides left: String? = nil) -> String? {
        let open = slugs.filter { slug in !(hubLeft && isHub(slug)) && left.map { same($0, slug) } != true }
        return open.first(where: isHub) ?? open.first
    }

    /// A public server lets anyone in, also who left it from another device: before coming back to it unasked, the home
    /// says one's servers. The others refuse by themselves, and an owner cannot leave.
    static func waitsForList(_ slug: String, _ spaces: [SpaceEntry]) -> Bool {
        !isHub(slug) && spaces.contains {
            same($0.slug, slug) && $0.kind == "mine" && $0.owner != true && $0.access.lowercased() == "public"
        }
    }

    static func isHub(_ slug: String) -> Bool { same(slug, AddServer.official) }

    private static func same(_ one: String, _ other: String) -> Bool { one.caseInsensitiveCompare(other) == .orderedSame }
}
