import SwiftUI

/// The last line of a server's menu: leaving it, asked first, or taking a self-hosted one off the list.
struct LeaveServerItem: View {
    @EnvironmentObject private var app: AppModel
    let slug: String
    @Binding var asking: PlaceDeparture.Ask?

    var body: some View {
        if app.isCustomSpace(slug: slug) {
            Divider()
            Button(role: .destructive) {
                Task { try? await app.leaveServer(slug: slug) }
            } label: {
                Label(app.l10n.t("Retirer ce serveur", "Remove server"), systemImage: "trash")
            }
        } else if let ask = app.leaveAsk(slug) {
            Divider()
            Button(role: .destructive) {
                asking = ask
            } label: {
                Label(app.l10n.t("Quitter le serveur", "Leave server"), systemImage: "rectangle.portrait.and.arrow.right")
            }
        }
    }
}

private struct LeaveServerDialog: ViewModifier {
    @EnvironmentObject private var app: AppModel
    @Binding var asking: PlaceDeparture.Ask?

    func body(content: Content) -> some View {
        content.confirmationDialog(
            asking?.title(app.l10n) ?? "",
            isPresented: Binding(get: { asking != nil }, set: { if !$0 { asking = nil } }),
            titleVisibility: .visible,
            presenting: asking
        ) { ask in
            Button(app.l10n.leaveVoice, role: .destructive) {
                Task { await app.leave(ask) }
            }
            Button(app.l10n.cancel, role: .cancel) {}
        } message: { ask in
            Text(ask.words(app.l10n))
        }
    }
}

extension View {
    /// Asks before leaving the server chosen in a `LeaveServerItem`.
    @MainActor func asksBeforeLeaving(_ asking: Binding<PlaceDeparture.Ask?>) -> some View {
        modifier(LeaveServerDialog(asking: asking))
    }
}
