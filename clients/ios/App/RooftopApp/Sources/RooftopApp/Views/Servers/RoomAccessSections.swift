import SwiftUI

/// Under « Qui entre ici »: what each role may do there (`RoomAccessParts.kt` on Android).
struct RoomAccessSections: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette

    let room: Channel
    let busy: Bool
    let ask: (ServerChange) -> Void

    private var access: RoomAccess {
        RoomAccess(room: room, roles: app.roles, me: app.members.first { $0.id == app.myMemberID })
    }

    var body: some View {
        whoMay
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
