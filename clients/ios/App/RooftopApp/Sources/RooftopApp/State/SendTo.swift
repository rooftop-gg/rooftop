import Foundation

/// A place « Send to… » offers for sharing from another app.
struct SendPlace: Identifiable, Equatable {
    let destination: ChatDestination
    let name: String
    let sub: String
    var friend: Person?
    var group = false
    var encrypted = false
    var lastAt: Int64 = 0
    var id: String { destination.id }

    /// Case and accents do not count.
    func matches(_ words: String) -> Bool {
        let asked = words.trimmingCharacters(in: .whitespacesAndNewlines)
        return asked.isEmpty || name.range(of: asked, options: [.caseInsensitive, .diacriticInsensitive]) != nil
    }
}

extension Channel {
    /// Whether one may write in it. A server of before does not say: a room to read alone is not listed.
    func takes(files: Bool) -> Bool {
        isText && (caps?.write ?? (readonly != true)) && (!files || caps?.attachFiles ?? true)
    }
}

extension AppModel {
    /// Every place one can send to now: the friends, the groups and the rooms of the server on screen, the last ones used first.
    func sendPlaces(files: Bool) -> [SendPlace] {
        let people = friends.map {
            SendPlace(destination: .direct(targetID: $0.id, title: $0.name, isGroup: false), name: $0.name, sub: l10n.t("Message privé", "Direct message"),
                      friend: $0, encrypted: isDmE2eeEnabled($0.id), lastAt: $0.lastAt)
        }
        let together = groups.map {
            SendPlace(destination: .direct(targetID: $0.id, title: $0.displayTitle, isGroup: true), name: $0.displayTitle, sub: l10n.t("Groupe", "Group"),
                      group: true, encrypted: isDmE2eeEnabled($0.id), lastAt: $0.lastAt)
        }
        let rooms = !serverConnected ? [] : channels.filter { $0.takes(files: files) }.sorted { ($0.position, $0.name) < ($1.position, $1.name) }.map {
            SendPlace(destination: .channel(serverURL: activeServerURL, channelID: $0.id, title: "#\($0.name)"), name: $0.name, sub: serverInfo.name,
                      encrypted: isChannelEncrypted($0.id))
        }
        let talks = (people + together).sorted { $0.lastAt != $1.lastAt ? $0.lastAt > $1.lastAt : $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
        return talks + rooms
    }
}
