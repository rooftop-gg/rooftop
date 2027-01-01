import SwiftUI

/// Non-blocking 0-5 post-call rating card (« C'était comment ? ») matching Web & Desktop.
/// Auto-dismisses with `rate_skip` after 20 s if no score is picked.
struct CallRatingCard: View {
    @EnvironmentObject private var app: AppModel
    let pending: PendingCallRating
    let palette: RooftopPalette

    @State private var selectedScore: Int?
    @State private var selectedReasons: Set<CallRatingReason> = []
    @State private var comment = ""

    private func reasonLabel(_ reason: CallRatingReason) -> String {
        switch reason {
        case .sound: return app.l10n.t("Son coupé", "Sound cut")
        case .crash: return app.l10n.t("Ça a planté", "It crashed")
        case .complicated: return app.l10n.t("Trop compliqué", "Too complicated")
        case .other: return app.l10n.t("Autre", "Other")
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .center) {
                Text(app.l10n.t("C'était comment ?", "How was it?"))
                    .font(.ui(.headline, .semibold))
                    .foregroundColor(palette.textPrimary)
                Spacer()
                Button {
                    if let score = selectedScore {
                        app.submitCallRating(score: score, reasons: Array(selectedReasons), text: comment)
                    } else {
                        app.dismissCallRating()
                    }
                } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundColor(palette.textSecondary)
                        .frame(width: 30, height: 30)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(app.l10n.t("Plus tard", "Later"))
            }

            HStack(spacing: 6) {
                ForEach(0...5, id: \.self) { value in
                    let isPicked = selectedScore == value
                    let bg: Color = {
                        guard isPicked else { return palette.surface }
                        if value <= 2 { return palette.danger }
                        if value == 3 { return palette.warning }
                        return palette.accent
                    }()
                    let fg: Color = {
                        guard isPicked else { return palette.textPrimary }
                        if value == 3 && !palette.isLight { return palette.bg }
                        return .white
                    }()
                    Button {
                        withAnimation(.easeOut(duration: 0.18)) {
                            selectedScore = value
                            if value > 2 { selectedReasons.removeAll() }
                        }
                    } label: {
                        Text("\(value)")
                            .font(.ui(.subheadline, .semibold))
                            .foregroundColor(fg)
                            .frame(maxWidth: .infinity, minHeight: 38)
                            .background(bg, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                            .overlay(
                                RoundedRectangle(cornerRadius: 10, style: .continuous)
                                    .stroke(isPicked ? bg : palette.border, lineWidth: 1)
                            )
                    }
                    .buttonStyle(.plain)
                }
            }

            HStack {
                Text(app.l10n.t("0 · très mauvais", "0 · very bad"))
                Spacer()
                Text(app.l10n.t("5 · parfait", "5 · perfect"))
            }
            .font(.ui(.caption2))
            .foregroundColor(palette.textMuted)

            if let score = selectedScore {
                VStack(alignment: .leading, spacing: 8) {
                    Text(score <= 2
                         ? app.l10n.t("Qu'est-ce qui a cloché ?", "What went wrong?")
                         : app.l10n.t("Un mot ?", "A word?"))
                        .font(.ui(.footnote, .medium))
                        .foregroundColor(palette.textSecondary)

                    if score <= 2 {
                        LazyVGrid(columns: [GridItem(.adaptive(minimum: 112), spacing: 6)], alignment: .leading, spacing: 6) {
                            ForEach(CallRatingReason.allCases) { reason in
                                let active = selectedReasons.contains(reason)
                                Button {
                                    if active { selectedReasons.remove(reason) }
                                    else { selectedReasons.insert(reason) }
                                } label: {
                                    Text(reasonLabel(reason))
                                        .font(.ui(.caption, .medium))
                                        .foregroundColor(active ? palette.accentText : palette.textPrimary)
                                        .padding(.horizontal, 10)
                                        .padding(.vertical, 6)
                                        .frame(maxWidth: .infinity)
                                        .background(
                                            (active ? palette.accentSoft : palette.surface),
                                            in: Capsule()
                                        )
                                        .overlay(
                                            Capsule().stroke(active ? palette.accent : palette.border, lineWidth: 1)
                                        )
                                }
                                .buttonStyle(.plain)
                            }
                        }
                    }

                    TextField(
                        score <= 2
                            ? app.l10n.t("Raconte en une phrase (facultatif)", "Tell it in one sentence (optional)")
                            : app.l10n.t("Facultatif", "Optional"),
                        text: $comment,
                        axis: .vertical
                    )
                    .lineLimit(1...3)
                    .font(.ui(.subheadline))
                    .foregroundColor(palette.textPrimary)
                    .padding(10)
                    .background(palette.surface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 10, style: .continuous)
                            .stroke(palette.border, lineWidth: 1)
                    )
                    .onChange(of: comment) { next in
                        if next.count > CallRatingProtocol.textMaxLength {
                            comment = String(next.prefix(CallRatingProtocol.textMaxLength))
                        }
                    }

                    HStack {
                        Spacer()
                        Button {
                            app.submitCallRating(score: score, reasons: Array(selectedReasons), text: "")
                        } label: {
                            Text(app.l10n.t("Passer", "Skip"))
                                .font(.ui(.subheadline, .medium))
                                .foregroundColor(palette.textSecondary)
                                .padding(.horizontal, 12)
                                .padding(.vertical, 8)
                        }
                        .buttonStyle(.plain)

                        Button {
                            app.submitCallRating(score: score, reasons: Array(selectedReasons), text: comment)
                        } label: {
                            Text(app.l10n.t("Envoyer", "Send"))
                                .font(.ui(.subheadline, .semibold))
                                .foregroundColor(.white)
                                .padding(.horizontal, 16)
                                .padding(.vertical, 8)
                                .background(palette.accent, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                        }
                        .buttonStyle(.plain)
                    }
                }
                .transition(.opacity)
            }
        }
        .padding(14)
        .frame(maxWidth: 420)
        .background(palette.surfaceElevated, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .stroke(palette.border, lineWidth: 1)
        )
        .shadow(color: .black.opacity(0.32), radius: 14, y: 6)
        .task(id: "\(pending.ask)-\(selectedScore.map(String.init) ?? "none")") {
            guard selectedScore == nil else { return }
            try? await Task.sleep(nanoseconds: UInt64(CallRatingProtocol.autoDismissSeconds * 1_000_000_000))
            guard !Task.isCancelled, selectedScore == nil else { return }
            app.dismissCallRating()
        }
        .onChange(of: pending.ask) { _ in
            selectedScore = nil
            selectedReasons.removeAll()
            comment = ""
        }
    }
}
