import SwiftUI

/// Compact elevated vertical `@mention` autocomplete list anchored above the chat composer.
struct MentionSuggestionsPopup: View {
    let suggestions: [MentionCandidate]
    let serverBase: String?
    let onSelect: (MentionCandidate) -> Void

    @Environment(\.rooftopPalette) private var palette

    static let rowHeight: CGFloat = 44
    static let maxVisibleRows: Int = 5

    static func preferredHeight(for count: Int) -> CGFloat {
        min(CGFloat(max(count, 0)) * rowHeight, rowHeight * CGFloat(maxVisibleRows))
    }

    var body: some View {
        let listHeight = Self.preferredHeight(for: suggestions.count)
        Group {
            if suggestions.count > Self.maxVisibleRows {
                ScrollView(.vertical, showsIndicators: true) {
                    rowsContent
                }
            } else {
                rowsContent
            }
        }
        .frame(height: listHeight)
        .background(palette.surfaceElevated, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .stroke(palette.border, lineWidth: 1)
        )
        .shadow(color: Color.black.opacity(0.24), radius: 10, x: 0, y: -2)
        .padding(.horizontal, 10)
        .padding(.top, 6)
        .padding(.bottom, 4)
        .accessibilityIdentifier("mention-suggestions-list")
    }

    private var rowsContent: some View {
        VStack(spacing: 0) {
            ForEach(Array(suggestions.enumerated()), id: \.element.id) { index, candidate in
                Button {
                    onSelect(candidate)
                } label: {
                    HStack(spacing: 10) {
                        RooftopAvatarView(
                            name: candidate.name,
                            avatarID: candidate.avatar,
                            serverBase: candidate.isHome ? nil : serverBase,
                            isHome: candidate.isHome,
                            colorHex: candidate.colorHex,
                            size: 28,
                            status: candidate.status ?? (candidate.online ? "online" : nil)
                        )
                        VStack(alignment: .leading, spacing: 1) {
                            Text(candidate.name)
                                .font(.ui(.subheadline, .semibold))
                                .foregroundColor(candidate.colorHex.flatMap { Color(hexString: $0) } ?? palette.textPrimary)
                                .lineLimit(1)
                            if let handle = candidate.handle?.trimmingCharacters(in: .whitespacesAndNewlines),
                               !handle.isEmpty,
                               handle.caseInsensitiveCompare(candidate.name) != .orderedSame {
                                Text("@\(handle)")
                                    .font(.ui(.caption, .regular))
                                    .foregroundColor(palette.textMuted)
                                    .lineLimit(1)
                            }
                        }
                        Spacer(minLength: 8)
                        Image(systemName: "at")
                            .font(.icon(.caption2, .semibold))
                            .foregroundColor(palette.textMuted.opacity(0.7))
                    }
                    .padding(.horizontal, 12)
                    .frame(minHeight: Self.rowHeight)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("@\(candidate.name)")
                if index < suggestions.count - 1 {
                    Divider()
                        .background(palette.border.opacity(0.6))
                        .padding(.leading, 50)
                }
            }
        }
    }
}
