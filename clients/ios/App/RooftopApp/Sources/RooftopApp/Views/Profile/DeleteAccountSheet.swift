import SwiftUI
import UIKit

/// Asked once before the account goes and, where the server wants to know, why. The answer is never needed: the button
/// that deletes waits for nothing.
struct DeleteAccountSheet: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var textSize

    @State private var goodbye: Goodbye?
    @State private var answer = GoodbyeAnswer()
    @State private var busy = false
    @State private var refused: String?
    @FocusState private var writing: Bool

    private static let field = "goodbye-why"

    var body: some View {
        ScrollViewReader { page in
            SheetPage(title: app.l10n.deleteAccount, held: busy) {
                VStack(alignment: .leading, spacing: 12) {
                    Text(app.l10n.t("Supprimer définitivement ton compte ?", "Permanently delete your account?"))
                        .font(.ui(.subheadline))
                        .foregroundColor(palette.textSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                    if goodbye != nil { question }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            } foot: {
                VStack(alignment: .leading, spacing: 10) {
                    if let refused {
                        Text(refused)
                            .font(.ui(.footnote))
                            .foregroundColor(palette.dangerText)
                            .accessibilityIdentifier("delete-account-refused")
                    }
                    CardButton(app.l10n.deleteAccount, nil, .danger, busy: busy, action: delete)
                        .accessibilityIdentifier("delete-account-confirm")
                    CardButton(app.l10n.cancel, nil) { dismiss() }.disabled(busy)
                }
            }
            .onChange(of: writing) { now in
                guard now else { return }
                Task {
                    // Once the keyboard is up.
                    try? await Task.sleep(nanoseconds: 350_000_000)
                    withAnimation { page.scrollTo(Self.field, anchor: .bottom) }
                }
            }
        }
        .task { goodbye = await app.askGoodbye() }
        .onChange(of: answer.note(goodbye)) { note in
            if let note { say(note.words(app.l10n)) }
        }
    }

    private var question: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text(app.l10n.t("Pourquoi tu pars ?", "Why are you leaving?")).font(.ui(.subheadline, .bold)).foregroundColor(palette.textPrimary)
                Text(app.l10n.t("Facultatif", "Optional")).font(.ui(.footnote)).foregroundColor(palette.textMuted)
            }
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isHeader)
            chips
            TextField(app.l10n.t("Dis-nous en une phrase…", "Tell us in a sentence…"), text: $answer.why, axis: .vertical)
                .font(.ui(.body))
                .foregroundColor(palette.textPrimary)
                .lineLimit(2...5)
                .focused($writing)
                .padding(12)
                .background(palette.bg, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(writing ? palette.accent : palette.border, lineWidth: writing ? 1.5 : 1))
                .onChange(of: answer.why) { now in
                    let kept = ServerText.cut(now, GoodbyeAnswer.whyMax)
                    if kept != now { answer.why = kept }
                }
                .accessibilityLabel(app.l10n.t("Dis-nous en une phrase…", "Tell us in a sentence…"))
                .accessibilityIdentifier(Self.field)
                .id(Self.field)
            if let note = answer.note(goodbye) {
                Text(note.words(app.l10n))
                    .font(.ui(.footnote))
                    .foregroundColor(palette.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .disabled(busy)
    }

    /// Side by side; one under the other, and smaller if need be, once the text is too big for a line.
    @ViewBuilder private var chips: some View {
        if textSize > .xxLarge {
            VStack(alignment: .leading, spacing: 4) { reasons }.minimumScaleFactor(0.5)
        } else {
            Wrap(spacing: 8) { reasons }
        }
    }

    private var reasons: some View {
        ForEach(GoodbyeAnswer.Reason.allCases) { one in
            SheetChip(label: one.label(app.l10n), on: answer.reasons.contains(one)) {
                if answer.reasons.remove(one) == nil { answer.reasons.insert(one) }
            }
            .accessibilityIdentifier("goodbye-\(one.rawValue)")
        }
    }

    private func delete() {
        guard !busy else { return }
        writing = false
        busy = true
        refused = nil
        Task {
            do {
                try await app.deleteAccount(answer)
                app.showToast(answer.farewell(app.l10n))
                dismiss()
            } catch {
                busy = false
                let why = GoodbyeAnswer.refusal(error, app.l10n)
                refused = why
                say(why)
            }
        }
    }

    /// After what VoiceOver is already saying.
    private func say(_ words: String) {
        UIAccessibility.post(notification: .announcement, argument: NSAttributedString(string: words, attributes: [.accessibilitySpeechQueueAnnouncement: true]))
    }
}
