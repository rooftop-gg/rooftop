import Foundation

/// Who comes in a room, as the web says it (`shared/roles.ts` `accessWho`).
enum RoomWho: String, CaseIterable {
    case all, roles, key
}

/// What one may do in the settings of a room, as the web decides it (`src/app/spaces/room-modal.ts`).
struct RoomRights: Equatable {
    var rename = false
    var topic = false
    var link = false
    var access = false
    /// Who comes in may be changed, not only read.
    var changeWho = false
    var lock = false
    var bans = false
    var delete = false
    /// Voice, reports or webhooks: set on the web or a computer.
    var elsewhere = false

    init(room: Channel, info: ServerInfo) {
        let caps = room.caps
        let away = room.isAway(info)
        rename = caps?.rename == true
        topic = caps?.edit == true
        // A room made before its members could no longer invite keeps that rule: only who leads it hands its link out.
        link = (room.noInvite != true || caps?.moderate == true) && !away
        access = caps?.manageAccess == true && !away
        changeWho = access && caps?.changeAccessMode == true
        lock = changeWho && caps?.lockWithKey == true
        bans = caps?.moderate == true
        delete = caps?.delete == true
        elsewhere = topic || bans || caps?.manageWebhooks == true
    }
}

extension Channel {
    /// The server's away room (`shared/protocol/voice.ts` `isAfkChannel`).
    func isAway(_ info: ServerInfo) -> Bool {
        if let away = info.afkChannelId, !away.isEmpty, id == away { return true }
        return name.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == "afk"
    }

    var who: RoomWho { access.flatMap(RoomWho.init(rawValue:)) ?? .all }

    /// The server's link, opening this room, with its key for who may hand it out (`src/app/voice/calls.ts` `roomLink`).
    func link(_ server: String) -> String {
        let safe = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.!~*'()")
        func plain(_ text: String) -> String { text.addingPercentEncoding(withAllowedCharacters: safe) ?? text }
        let key = inviteCode.flatMap { $0.isEmpty ? nil : "&rk=\(plain($0))" } ?? ""
        let parts = server.split(separator: "#", maxSplits: 1).map(String.init)
        guard parts.count == 2 else { return "\(server)#r=\(plain(id))\(key)" }
        return "\(parts[0])#\(parts[1].contains("=") ? parts[1] : "i=\(parts[1])")&r=\(plain(id))\(key)"
    }
}

public enum RoomNotify: String, Codable, CaseIterable, Sendable {
    case all, mentions, muted
}

/// What one asked of a room, kept by the account: the same on every device (`shared/home.ts` `RoomPref`).
public struct RoomPref: Codable, Equatable, Sendable {
    let room: String
    var notify: RoomNotify
    /// Set for a while: `notify` holds until then (ms), then the room is back to `back`.
    var until: Int64?
    var back: RoomNotify?

    func now(_ at: Date = Date()) -> RoomNotify { until == nil || cutUntil(at) != nil ? notify : back ?? .all }

    func cutUntil(_ at: Date = Date()) -> Date? {
        guard let until else { return nil }
        let end = Date(timeIntervalSince1970: Double(until) / 1000)
        return at < end ? end : nil
    }

    /// As the server will keep it: cut again, a room goes back to what it was before the first cut.
    static func set(_ room: String, _ notify: RoomNotify, until: Date?, was: RoomPref?, usual: RoomNotify, at: Date = Date()) -> RoomPref {
        guard let until else { return RoomPref(room: room, notify: notify) }
        let back = was.map { $0.cutUntil(at) != nil ? $0.back ?? usual : $0.now(at) } ?? usual
        return RoomPref(room: room, notify: notify, until: Int64(until.timeIntervalSince1970 * 1000), back: back)
    }
}

/// « Couper pendant »: as long as on the web (`shared/home.ts` `snoozeEnd`).
enum RoomCut: String, CaseIterable {
    case quarter, hour, night, tomorrow

    func end(_ now: Date = Date(), _ calendar: Calendar = .current) -> Date {
        switch self {
        case .quarter: return now.addingTimeInterval(15 * 60)
        case .hour: return now.addingTimeInterval(60 * 60)
        case .night: return now.addingTimeInterval(8 * 60 * 60)
        case .tomorrow:
            // Chosen in the small hours, that is this very morning.
            let day = calendar.component(.hour, from: now) >= 4 ? calendar.date(byAdding: .day, value: 1, to: now) ?? now : now
            return calendar.date(bySettingHour: 8, minute: 0, second: 0, of: day) ?? now.addingTimeInterval(8 * 60 * 60)
        }
    }
}

extension AppModel {
    /// The room of a conversation of the server on screen: a voice room, for its text.
    func room(of conversation: String) -> Channel? {
        channels.first { $0.isVoice && $0.textId == conversation } ?? channels.first { $0.id == conversation }
    }

    /// Of a room one asked nothing of: on the shared server, strangers never ring.
    var usualNotify: RoomNotify { serverInfo.open == true ? .mentions : .all }

    func roomNotify(_ room: String) -> RoomNotify { roomPrefs[room]?.now() ?? usualNotify }

    func setRoomNotify(_ room: String, _ notify: RoomNotify, until: Date? = nil) {
        let next = RoomPref.set(room, notify, until: until, was: roomPrefs[room], usual: usualNotify)
        homeSocket.setRoomPref(next)
        keepRoomPref(next)
    }

    /// Cut for a while or for good, back to what it was.
    func uncutRoom(_ room: String) {
        let back = roomPrefs[room]?.back ?? usualNotify
        setRoomNotify(room, back == .muted ? usualNotify : back)
    }

    func keepRoomPref(_ pref: RoomPref) {
        roomPrefs[pref.room] = pref
        guard serverConnected else { return }
        spaces = Self.reconcileSpacesWithActiveReads(spaces: spaces, activeSlug: selectedSpaceSlug, reads: countedReads(channelReads))
        updateAppBadge()
    }

    /// True when the whole server is muted (or currently snoozed) in `roomPrefs` (`space:<slug>`).
    public func isSpaceMuted(_ slug: String) -> Bool {
        let clean = slug.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !clean.isEmpty else { return false }
        return roomPrefs["space:\(clean)"]?.now() == .muted
    }

    func countedReads(_ reads: [String: ChannelRead]) -> [String: ChannelRead] {
        if isSpaceMuted(selectedSpaceSlug) { return [:] }
        let visibleTextIDs: Set<String>? = channels.isEmpty ? nil : Set(
            channels.flatMap { ch -> [String] in
                if ch.isVoice {
                    return ch.textId.flatMap { $0.isEmpty ? nil : [$0] } ?? []
                }
                return [ch.id]
            }
        )
        let filtered: [String: ChannelRead] = if let visibleTextIDs {
            reads.filter { visibleTextIDs.contains($0.key) }
        } else {
            reads
        }
        return Self.countedReads(filtered) { conversation in
            let room = self.room(of: conversation)?.id
            return (room.flatMap { self.roomPrefs[$0] } ?? self.roomPrefs[conversation])?.now() ?? self.usualNotify
        }
    }

    /// What the badges count, as the server does: nothing of a muted room, and one at most for those where only a mention rings.
    nonisolated static func countedReads(_ reads: [String: ChannelRead], mode: (String) -> RoomNotify) -> [String: ChannelRead] {
        var out: [String: ChannelRead] = [:]
        var quiet: String?
        for (conversation, read) in reads {
            switch mode(conversation) {
            case .muted: continue
            case .all: out[conversation] = read
            case .mentions:
                if read.unread > 0 { quiet = conversation }
                out[conversation] = ChannelRead(channel: read.channel, upTo: read.upTo, unread: 0, tagged: read.tagged)
            }
        }
        if let quiet, let read = out[quiet], !out.values.contains(where: { $0.unread > 0 }) {
            out[quiet] = ChannelRead(channel: read.channel, upTo: read.upTo, unread: 1, tagged: read.tagged)
        }
        return out
    }
}
