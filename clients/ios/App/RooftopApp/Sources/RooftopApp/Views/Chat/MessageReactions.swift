import SwiftUI
import UIKit

/// The emojis one reacts with, first thing in a message's menu.
struct ReactionPalette: View {
    static let emojis = ["👍", "❤️", "😂", "🔥", "🎉", "👀"]
    let onPick: (String) -> Void

    var body: some View {
        if #available(iOS 17.0, *) {
            group
                .controlGroupStyle(.palette)
                .menuActionDismissBehavior(.enabled)
        } else if #available(iOS 16.4, *) {
            group.menuActionDismissBehavior(.enabled)
        } else {
            group
        }
    }

    private var group: some View {
        ControlGroup {
            ForEach(Self.emojis, id: \.self) { emoji in
                if #available(iOS 16.4, *) {
                    Button { onPick(emoji) } label: {
                        Label { Text(emoji) } icon: { Image(uiImage: Self.picture(emoji)) }
                    }
                    .menuActionDismissBehavior(.enabled)
                } else {
                    Button { onPick(emoji) } label: {
                        Label { Text(emoji) } icon: { Image(uiImage: Self.picture(emoji)) }
                    }
                }
            }
        }
    }

    /// A menu draws pictures, not letters: the emoji as one, in its own colours.
    private static func picture(_ emoji: String) -> UIImage {
        let words = NSAttributedString(string: emoji, attributes: [.font: UIFont.systemFont(ofSize: 26)])
        return UIGraphicsImageRenderer(size: words.size()).image { _ in words.draw(at: .zero) }.withRenderingMode(.alwaysOriginal)
    }
}

/// Under a message: one capsule each, tinted when one reacted oneself. They go to the next line when there are many.
struct ReactionRow: View {
    let reactions: [Reaction]
    let me: String
    var customEmojis: [CustomEmoji] = []
    var serverBase: String? = nil
    let onTap: (String) -> Void
    var onAdd: (() -> Void)? = nil
    @Environment(\.rooftopPalette) private var palette

    private var customByName: [String: CustomEmoji] {
        Dictionary(customEmojis.map { ($0.name, $0) }, uniquingKeysWith: { first, _ in first })
    }

    var body: some View {
        Wrap(spacing: 6) {
            ForEach(reactions, id: \.emoji) { one in
                let mine = one.by.contains(me)
                Button { onTap(one.emoji) } label: {
                    HStack(spacing: 4) {
                        reactionGlyph(one.emoji)
                        Text("\(one.by.count)")
                            .font(.ui(.caption2, .semibold))
                            .foregroundColor(mine ? palette.accentText : palette.textSecondary)
                    }
                    .padding(.horizontal, 9)
                    .padding(.vertical, 5)
                    .frame(minHeight: 28)
                    .fixedSize(horizontal: true, vertical: true)
                    .background(mine ? palette.accentSoft : palette.surfaceElevated, in: Capsule())
                    .contentShape(Capsule())
                }
                .buttonStyle(.plain)
            }
            if let onAdd {
                Button { onAdd() } label: {
                    Image(systemName: "plus")
                        .font(.icon(size: 11, weight: .semibold))
                        .foregroundColor(palette.textSecondary)
                        .padding(.horizontal, 9)
                        .padding(.vertical, 5)
                        .frame(minHeight: 28)
                        .fixedSize(horizontal: true, vertical: true)
                        .background(palette.surfaceElevated, in: Capsule())
                        .contentShape(Capsule())
                }
                .buttonStyle(.plain)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .animation(nil, value: reactions)
    }

    @ViewBuilder
    private func reactionGlyph(_ raw: String) -> some View {
        if let customName = CustomEmoji.customTokenName(from: raw),
           let ce = customByName[customName],
           let url = ce.imageURL(serverBase: serverBase) {
            CachedAsyncImage(url: url, maxPixelSize: 64) { image in
                image.resizable().scaledToFit()
            } placeholder: {
                Text(raw)
                    .font(.ui(.caption2))
                    .foregroundColor(palette.textSecondary)
            }
            .frame(width: RooftopGlyph.emojiReact, height: RooftopGlyph.emojiReact)
        } else {
            Text(raw)
                .font(.ui(.footnote))
        }
    }
}

/// Side by side, then on the next line. Safely guards zero/unbounded width proposals for stable `LazyVStack` sizing.
struct Wrap: Layout {
    var spacing: CGFloat

    static func measure(itemSizes: [CGSize], maxWidth: CGFloat, spacing: CGFloat) -> (spots: [CGPoint], size: CGSize) {
        guard !itemSizes.isEmpty else { return ([], .zero) }
        let limit = (maxWidth.isFinite && maxWidth > 0) ? maxWidth : .greatestFiniteMagnitude
        var x: CGFloat = 0
        var y: CGFloat = 0
        var line: CGFloat = 0
        var widest: CGFloat = 0
        var spots: [CGPoint] = []
        spots.reserveCapacity(itemSizes.count)
        for size in itemSizes {
            let w = size.width.isFinite ? max(0, size.width) : 0
            let h = size.height.isFinite ? max(0, size.height) : 0
            if x > 0, x + w > limit {
                x = 0
                y += line + spacing
                line = 0
            }
            spots.append(CGPoint(x: x, y: y))
            widest = max(widest, x + w)
            x += w + spacing
            line = max(line, h)
        }
        let finalWidth = limit.isFinite ? min(widest, limit) : widest
        return (spots, CGSize(width: finalWidth, height: y + line))
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let maxWidth: CGFloat
        if let w = proposal.width, w.isFinite, w > 0 {
            maxWidth = w
        } else {
            maxWidth = .greatestFiniteMagnitude
        }
        let sizes = subviews.map { $0.sizeThatFits(.unspecified) }
        let placed = Self.measure(itemSizes: sizes, maxWidth: maxWidth, spacing: spacing)
        return CGSize(width: maxWidth.isFinite ? maxWidth : placed.size.width, height: placed.size.height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let maxWidth = (bounds.width.isFinite && bounds.width > 0) ? bounds.width : .greatestFiniteMagnitude
        let sizes = subviews.map { $0.sizeThatFits(.unspecified) }
        let spots = Self.measure(itemSizes: sizes, maxWidth: maxWidth, spacing: spacing).spots
        for ((one, size), at) in zip(zip(subviews, sizes), spots) {
            one.place(
                at: CGPoint(x: bounds.minX + at.x, y: bounds.minY + at.y),
                proposal: ProposedViewSize(width: size.width, height: size.height)
            )
        }
    }
}

struct SelectableText: Identifiable {
    let id = UUID()
    let text: String
}

/// The words of a message, to take a part of them. In the conversation a long press opens the message's menu.
struct SelectTextSheet: View {
    let text: String
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            ScrollView {
                Text(text)
                    .font(.ui(.body))
                    .foregroundColor(palette.textPrimary)
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(16)
            }
            .background(palette.bg.ignoresSafeArea())
            .navigationTitle(app.l10n.t("Sélectionner le texte", "Select text"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button(app.l10n.done) { dismiss() } } }
        }
        .presentationDetents([.medium, .large])
    }
}
