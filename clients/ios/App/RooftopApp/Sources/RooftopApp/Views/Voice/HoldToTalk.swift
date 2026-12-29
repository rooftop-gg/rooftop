import SwiftUI

/// Heard as long as it is held. A finger that leaves the button, that the system takes away, or a page left, lets it go.
struct HoldToTalk: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette
    @Environment(\.scenePhase) private var phase
    private enum Hold { case none, held, left }
    @GestureState private var hold = Hold.none
    @State private var size = CGSize.zero
    let cut: Bool

    var body: some View {
        let on = app.voice.talking && !cut
        Label(app.l10n.t("Maintenir", "Hold"), systemImage: cut ? "mic.slash.fill" : "mic.fill")
            .font(.ui(.headline, .semibold))
            .foregroundColor(on ? .white : cut ? palette.textMuted : palette.textPrimary)
            .frame(maxWidth: .infinity, minHeight: 56)
            .background(on ? palette.success : palette.surfaceElevated, in: Capsule())
            .contentShape(Capsule())
            .background(GeometryReader { box in
                Color.clear.onAppear { size = box.size }.onChange(of: box.size) { size = $0 }
            })
            .gesture(DragGesture(minimumDistance: 0).updating($hold) { finger, state, _ in
                let on = VoiceChoices.stillHolds(x: finger.location.x, y: finger.location.y, width: size.width, height: size.height)
                // Once out, coming back does not open it again: only another press does.
                state = state == .left || !on ? .left : .held
            }, including: cut ? .none : .all)
            .padding(.horizontal, 12)
            .padding(.top, 12)
            .background(palette.surface)
            .onChange(of: hold) { app.voice.talk($0 == .held) }
            .onChange(of: cut) { if $0 { app.voice.talk(false) } }
            .onChange(of: phase) { if $0 != .active { app.voice.talk(false) } }
            .onDisappear { app.voice.talk(false) }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(app.l10n.t("Pour parler", "To talk"))
            .accessibilityAddTraits(on ? [.isButton, .isSelected] : .isButton)
            // Nothing is held with VoiceOver: one tap opens, another closes.
            .accessibilityAction { if !cut { app.voice.talk(!app.voice.talking) } }
    }
}
