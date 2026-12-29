import Foundation

extension AppModel {
    /// The room one is in, that a friend can be asked into: one of the server on screen.
    var liveRoom: Channel? {
        guard let session = voice.session, !session.isHome, session.serverURL == activeServerURL else { return nil }
        return DmTogether.rooms(channels, serverInfo).first { $0.id == session.targetID }
    }

    var invitableRooms: [Channel] { serverConnected ? DmTogether.rooms(channels, serverInfo) : [] }

    func invite(_ friend: Person, to room: Channel) {
        let text = DmTogether.invite(l10n.t("Viens dans {0}, sur {1} :", "Come to {0}, on {1}:"), to: room, of: serverInfo.name, link: shareableInviteURL(for: selectedSpaceSlug))
        sendMessage(to: .direct(targetID: friend.id, title: friend.name, isGroup: false), text: text)
    }

    /// The server at `address`, or straight into a room of it. False when only a browser opens it: it is not of Rooftop.
    func goToServer(_ address: String, room: WhereInfo? = nil) -> Bool {
        guard let slug = DmTogether.slug(at: address, spaces: spaces, own: savedCustomServers.map { ($0.url, $0.slug) }, frontURL: api.frontURL) else { return false }
        if let room, let id = room.roomId {
            joinVoice(slug: slug, serverName: room.server, channelID: id, label: room.room ?? id)
        } else {
            selectedTab = .servers
            selectSpace(slug: slug)
        }
        return true
    }
}
