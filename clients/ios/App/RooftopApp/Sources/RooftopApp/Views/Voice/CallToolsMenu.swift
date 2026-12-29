import SwiftUI

/// What the Tools of a call lead to.
enum CallTool { case watch, soundbox, wizz, flip, chat, settings }

/// What they show now.
struct CallTools: Equatable {
    /// True while a video is on, nil where the room cannot watch together.
    var watch: Bool?
    var listenOnly = false
    var mayWizz = true
    var camera = false
    var chat = false
}

/// In the bar of the call, as `dockToolsMenu` on the web. No recording nor clips: phones do not have them.
struct CallToolsButton: View {
    @EnvironmentObject private var app: AppModel
    @ObservedObject var watching: WatchRoom
    let session: ActiveVoiceSession
    let chat: Bool
    @Binding var showWatch: Bool
    let act: (CallTool) -> Void

    var body: some View {
        CallToolsMenu(
            tools: CallTools(
                watch: watching.isOffered ? watching.watch != nil : nil,
                listenOnly: !app.soundbox.mayPlay,
                mayWizz: app.canSendVoiceWizz,
                camera: session.cameraEnabled,
                chat: chat
            ),
            l10n: app.l10n,
            act: act
        )
        .equatable()
        .onChange(of: watching.isOffered) { if !$0 { showWatch = false } }
    }
}

/// Drawn again only when a line changes: the call says who speaks many times a second, and that would shake an open menu.
private struct CallToolsMenu: View, Equatable {
    @Environment(\.rooftopPalette) private var palette
    let tools: CallTools
    let l10n: L10n
    let act: (CallTool) -> Void

    nonisolated static func == (a: Self, b: Self) -> Bool { a.tools == b.tools && a.l10n.lang == b.l10n.lang }

    var body: some View {
        let watchOn = l10n.t("Watch Together en cours", "Watch Together live")
        let soundbox = l10n.t("Soundbox", "Soundbox")
        Menu {
            if let on = tools.watch {
                row(.watch, on ? watchOn : "Watch Together", "film")
            }
            // It still opens: one's own sounds and the volume are there.
            row(.soundbox, tools.listenOnly ? "\(soundbox) · \(l10n.t("Écoute seule dans ce salon", "Listen-only in this room"))" : soundbox, "music.note")
            row(.wizz, l10n.wizz, "bolt.fill").disabled(!tools.mayWizz)
            if tools.camera {
                row(.flip, l10n.t("Inverser", "Flip camera"), "camera.rotate")
            }
            if tools.chat {
                row(.chat, l10n.t("Chat", "Chat"), "bubble.left.and.bubble.right")
            }
            Divider()
            row(.settings, l10n.t("Réglages", "Settings"), "gearshape")
        } label: {
            Image(systemName: "slider.horizontal.3")
                .foregroundColor(tools.watch == true ? palette.accentText : palette.textPrimary)
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .accessibilityLabel(l10n.t("Outils", "Tools"))
        .accessibilityValue(tools.watch == true ? watchOn : "")
        .accessibilityIdentifier("voice-tools")
    }

    private func row(_ tool: CallTool, _ label: String, _ symbol: String) -> some View {
        Button { act(tool) } label: { Label(label, systemImage: symbol) }
    }
}
