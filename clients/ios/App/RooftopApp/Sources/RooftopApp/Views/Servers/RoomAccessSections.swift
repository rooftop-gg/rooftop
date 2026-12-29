import SwiftUI

/// Under « Qui entre ici »: who has the key of a private room, then what each role may do there (`RoomAccessParts.kt` on Android).
struct RoomAccessSections: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette

    let room: Channel
    /// Whether one may hand its key out.
    let keys: Bool
    let busy: Bool
    let ask: (ServerChange) -> Void

    private var access: RoomAccess {
        RoomAccess(room: room, roles: app.roles, me: app.members.first { $0.id == app.myMemberID })
    }

    var body: some View {
        if room.who == .key, keys { keyHolders }
        whoMay
    }

    private var keyHolders: some View {
        let holders = access.keyHolders(app.members)
        // A server of one's own says who its members are: their handles prove nothing there.
        let friends = app.isCustomSpace(slug: app.selectedSpaceSlug) ? [] : Set(app.friends.map { $0.name.lowercased() })
        return Section(app.l10n.t("Sur clé", "On a key")) {
            if holders.isEmpty {
                Text(app.l10n.t("Personne n'a encore la clé.", "Nobody has the key yet.")).foregroundColor(palette.textMuted)
            }
            ForEach(holders) { one in
                row(one.name, app.l10n.t("Reprendre sa clé", "Take their key back"), .roomKey(id: room.id, member: one.id, given: false))
            }
            ForEach(access.mayReceiveKey(app.members, friends: friends)) { one in
                row("@\(one.accountHandle ?? "")", app.l10n.t("Offrir une clé", "Give a key"), .roomKey(id: room.id, member: one.id, given: true))
            }
            Button {
                ask(.newRoomLink(id: room.id, before: room.inviteCode))
            } label: {
                HStack {
                    Image(systemName: "arrow.clockwise").foregroundColor(palette.accent)
                    Text(app.l10n.t("Nouveau lien", "New link")).foregroundColor(palette.textPrimary)
                }
            }
            .disabled(busy)
        }
        .listRowBackground(palette.surface)
    }

    private func row(_ name: String, _ label: String, _ change: ServerChange) -> some View {
        HStack {
            Text(name).foregroundColor(palette.textPrimary).lineLimit(1)
            Spacer(minLength: 12)
            SettingsAct(label: label) { ask(change) }.disabled(busy)
        }
    }

    private var whoMay: some View {
        let access = self.access
        return Section(app.l10n.t("Qui peut", "Who may")) {
            ForEach(access.lines) { role in
                line(access, role.id, said(role), Color(hexString: role.color) ?? palette.textSecondary)
            }
            line(access, RoomAccess.guests, app.l10n.t("Invités sans compte", "Guests without an account"), palette.textMuted)
        }
        .listRowBackground(palette.surface)
    }

    private func line(_ access: RoomAccess, _ id: String, _ name: String, _ color: Color) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 8) {
                Circle().fill(color).frame(width: 8, height: 8)
                Text(name).foregroundColor(palette.textPrimary).lineLimit(1)
            }
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 130), spacing: 8, alignment: .leading)], alignment: .leading, spacing: 0) {
                ForEach(access.boxes, id: \.self) { box in
                    let on = access.holds(id, box)
                    let may = access.mayChange(id, box)
                    SheetChip(label: said(box), symbol: on ? "checkmark" : "xmark", on: on) {
                        ask(.roomBox(id: room.id, line: id, box, on: !on))
                    }
                    .opacity(may ? 1 : 0.5)
                    .disabled(busy || !may)
                    .accessibilityLabel("\(name), \(said(box))")
                }
            }
        }
        .padding(.vertical, 4)
    }

    /// The server names its own roles in French.
    private func said(_ role: Role) -> String {
        guard role.isSystem == true else { return role.name }
        switch (role.id, role.name) {
        case ("mod", "Modérateur"), ("mod", "Moderator"): return app.l10n.t("Modérateur", "Moderator")
        case ("member", "Membre"), ("member", "Member"): return app.l10n.t("Membre", "Member")
        default: return role.name
        }
    }

    private func said(_ box: RoomBox) -> String {
        switch box {
        case .see: return app.l10n.t("Voir", "See")
        case .write: return app.l10n.t("Écrire", "Write")
        case .speak: return app.l10n.t("Parler", "Speak")
        case .share: return app.l10n.t("Partager l'écran", "Share screen")
        }
    }
}
