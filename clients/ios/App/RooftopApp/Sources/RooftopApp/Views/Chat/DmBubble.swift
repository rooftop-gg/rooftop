import SwiftUI
import UIKit

extension DmSide {
    static let face: CGFloat = 26
    static let gap: CGFloat = 8
    /// The widest a bubble grows, of the width of the conversation (`dms.css`, compact).
    static let share: CGFloat = 0.84

    /// What a picture may take of the narrowest screens: never more than its bubble.
    @MainActor static var media: CGFloat { min(260, (UIScreen.main.bounds.width - 24) * share - 24) }

    /// The space above, in a list whose rows are 6 apart: 12 before the first of a run, 3 between the others.
    static func top(_ follows: Bool) -> CGFloat { follows ? -3 : 6 }

    /// The corner by the speaker is sharp, and so is the one that touches the bubble before.
    func shape(follows: Bool) -> UnevenRoundedRectangle {
        let before: CGFloat = follows ? 4 : 14
        return self == .mine
            ? UnevenRoundedRectangle(topLeadingRadius: 14, bottomLeadingRadius: 14, bottomTrailingRadius: 4, topTrailingRadius: before, style: .continuous)
            : UnevenRoundedRectangle(topLeadingRadius: before, bottomLeadingRadius: 4, bottomTrailingRadius: 14, topTrailingRadius: 14, style: .continuous)
    }
}

/// Never wider than its share of the conversation, and no wider than what it holds.
private struct BubbleWidth: Layout {
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        subviews.first?.sizeThatFits(capped(proposal)) ?? .zero
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        subviews.first?.place(at: bounds.origin, proposal: ProposedViewSize(width: bounds.width, height: bounds.height))
    }

    private func capped(_ proposal: ProposedViewSize) -> ProposedViewSize {
        guard let width = proposal.width, width.isFinite, width > 0 else { return proposal }
        return ProposedViewSize(width: min(width, (width + DmSide.face + DmSide.gap) * DmSide.share, 560), height: nil)
    }
}

private struct DmBubble: ViewModifier {
    let side: DmSide?
    let follows: Bool
    /// Still leaving: its bubble is paler, its words are not.
    let leaving: Bool
    @Environment(\.rooftopPalette) private var palette

    func body(content: Content) -> some View {
        if let side {
            let shape = side.shape(follows: follows)
            BubbleWidth {
                content
                    .padding(.horizontal, 12)
                    .padding(.vertical, 8)
                    .frame(minWidth: 56, alignment: side == .mine ? .trailing : .leading)
                    .background {
                        ZStack {
                            shape.fill(palette.surfaceElevated)
                            if side == .mine { shape.fill(palette.bubbleTint) }
                        }
                        .opacity(leaving ? 0.6 : 1)
                    }
                    .overlay {
                        shape.strokeBorder(side == .mine ? palette.accent.opacity(palette.isLight ? 0.28 : 0.36) : palette.border, lineWidth: 1)
                    }
            }
            .frame(maxWidth: .infinity, alignment: side == .mine ? .trailing : .leading)
        } else {
            content
        }
    }
}

extension View {
    /// In its bubble, on its side of the row. Without a side, as it was.
    func dmBubble(_ side: DmSide?, follows: Bool, leaving: Bool = false) -> some View {
        modifier(DmBubble(side: side, follows: follows, leaving: leaving))
    }
}

/// The first line of a bubble: when it was written. Whose it is, its side says; read aloud, its name does.
struct BubbleHead: View {
    let name: String
    /// Another face than the usual one is named.
    var named = false
    var nameColor: Color?
    let time: String
    var edited = false
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette

    var body: some View {
        HStack(spacing: 6) {
            if named { Text(name).font(.ui(.subheadline, .semibold)).foregroundColor(nameColor ?? palette.textPrimary) }
            Text(time)
            if edited { Text(app.l10n.editedTag) }
        }
        .font(.ui(.caption2))
        .foregroundColor(palette.textMuted)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel([name, time, edited ? app.l10n.editedTag : nil].compactMap { $0 }.joined(separator: ", "))
    }
}

/// The beginning of a long message, and what shows the rest.
struct Folded<Content: View>: View {
    private let text: String
    private let content: Content
    @State private var open = false
    /// Kept from one drawing to the next: every key pressed draws the messages again.
    @State private var count = LineCount()
    /// Follows the size of the letters: as many lines are read whatever it is.
    @ScaledMetric(relativeTo: .body) private var height: CGFloat = 236
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette

    init(_ text: String, @ViewBuilder content: () -> Content) {
        self.text = text
        self.content = content()
    }

    var body: some View {
        if let lines = count.of(text) {
            VStack(alignment: .leading, spacing: 0) {
                if open {
                    content
                } else {
                    content
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxHeight: height * app.fontScale, alignment: .top)
                        .mask(LinearGradient(stops: [.init(color: .black, location: 0.73), .init(color: .clear, location: 1)], startPoint: .top, endPoint: .bottom))
                        .contentShape(Rectangle())
                }
                Button { open.toggle() } label: {
                    Text(open ? app.l10n.t("Réduire", "Show less")
                         : app.l10n.t("Voir plus · {0} lignes", "Show more · {0} lines").replacingOccurrences(of: "{0}", with: "\(lines)"))
                        .font(.ui(.footnote, .semibold))
                        .foregroundColor(palette.accentText)
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
        } else {
            content
        }
    }
}
