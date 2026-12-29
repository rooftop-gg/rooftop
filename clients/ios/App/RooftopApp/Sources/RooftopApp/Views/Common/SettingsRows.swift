import SwiftUI

/// What a settings page is made of, the same for a server and for a room.

/// The word one taps at the end of a row.
struct SettingsAct: View {
    @Environment(\.rooftopPalette) private var palette
    let label: String
    let action: () -> Void

    var body: some View {
        Button(label, action: action)
            .font(.ui(.subheadline, .semibold))
            .foregroundColor(palette.accent)
            .buttonStyle(.borderless)
    }
}

/// What is set now, and a tap to write another.
struct SettingsValue: View {
    @Environment(\.rooftopPalette) private var palette
    let label: String
    let text: String
    var arrow = false
    /// nil shows it alone.
    let open: (() -> Void)?

    var body: some View {
        Button {
            open?()
        } label: {
            HStack {
                Text(label).foregroundColor(palette.textPrimary)
                Spacer(minLength: 16)
                Text(text).foregroundColor(palette.textMuted).lineLimit(1)
                if arrow { Image(systemName: "chevron.right").font(.icon(size: 13, weight: .semibold)).foregroundColor(palette.textMuted) }
            }
        }
        .disabled(open == nil)
    }
}

/// What cannot be undone: asked once more before it is done.
struct SettingsDanger: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette
    let label: String
    let ask: String
    let about: String
    let action: () -> Void
    @State private var asking = false

    var body: some View {
        Button(role: .destructive) {
            asking = true
        } label: {
            HStack {
                Image(systemName: "trash")
                Text(label)
            }
            .foregroundColor(palette.dangerText)
        }
        .confirmationDialog(ask, isPresented: $asking, titleVisibility: .visible) {
            Button(label, role: .destructive, action: action)
            Button(app.l10n.cancel, role: .cancel) {}
        } message: {
            Text(about)
        }
    }
}
