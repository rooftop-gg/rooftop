import SwiftUI
import UIKit

/// Full searchable emoji & server custom emoji reaction picker sheet.
struct EmojiPickerSheet: View {
    let serverEmojis: [CustomEmoji]
    let serverBase: String?
    let onPick: (String) -> Void

    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette
    @Environment(\.dismiss) private var dismiss

    @State private var query = ""
    @State private var recents: [String] = EmojiCatalog.recentEmojis()

    private let columns = Array(repeating: GridItem(.flexible(), spacing: 4), count: 8)
    private let catalog = EmojiCatalog.shared

    private var customByName: [String: CustomEmoji] {
        Dictionary(serverEmojis.map { ($0.name, $0) }, uniquingKeysWith: { first, _ in first })
    }

    private var visibleRecents: [String] {
        recents.filter { token in
            if let customName = CustomEmoji.customTokenName(from: token) {
                return customByName[customName] != nil
            }
            return true
        }
    }

    private var trimmedQuery: String {
        query.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private var matchingServerEmojis: [CustomEmoji] {
        guard !trimmedQuery.isEmpty else { return serverEmojis }
        return serverEmojis.filter { EmojiCatalog.matchesCustomEmoji($0.name, query: trimmedQuery) }
    }

    private var searchUnicodeResults: [EmojiEntry] {
        catalog.search(trimmedQuery, limit: 120)
    }

    var body: some View {
        NavigationStack {
            ScrollViewReader { proxy in
                VStack(spacing: 0) {
                    searchBar
                        .padding(.horizontal, 14)
                        .padding(.top, 10)
                        .padding(.bottom, 8)

                    if trimmedQuery.isEmpty {
                        categoryJumpStrip(proxy: proxy)
                            .padding(.bottom, 6)
                    }

                    Divider().background(palette.border)

                    ScrollView {
                        LazyVStack(alignment: .leading, spacing: 16) {
                            if !trimmedQuery.isEmpty {
                                searchResultsContent
                            } else {
                                browseContent
                            }
                        }
                        .padding(.horizontal, 14)
                        .padding(.vertical, 12)
                    }
                    .scrollDismissesKeyboard(.interactively)
                }
            }
            .background(palette.bg.ignoresSafeArea())
            .navigationTitle(app.l10n.reactionsTitle)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button(app.l10n.done) { dismiss() }
                }
            }
        }
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
    }

    private var searchBar: some View {
        HStack(spacing: 8) {
            Image(systemName: "magnifyingglass")
                .font(.icon(.subheadline))
                .foregroundColor(palette.textMuted)
            TextField(app.l10n.searchEmojisPlaceholder, text: $query)
                .font(.ui(.subheadline))
                .foregroundColor(palette.textPrimary)
                .autocorrectionDisabled()
                .textInputAutocapitalization(.never)
            if !query.isEmpty {
                Button { query = "" } label: {
                    Image(systemName: "xmark.circle.fill")
                        .font(.icon(.subheadline))
                        .foregroundColor(palette.textMuted)
                }
                .buttonStyle(.plain)
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 9)
        .background(palette.surfaceElevated, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .stroke(palette.border, lineWidth: 1)
        )
    }

    private func categoryJumpStrip(proxy: ScrollViewProxy) -> some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
                if !visibleRecents.isEmpty {
                    Button {
                        withAnimation(.easeOut(duration: 0.2)) { proxy.scrollTo("section:recents", anchor: .top) }
                    } label: {
                        Image(systemName: "clock")
                            .font(.icon(size: 14, weight: .semibold))
                            .foregroundColor(palette.textSecondary)
                            .frame(width: 34, height: 30)
                            .background(palette.surfaceElevated, in: Capsule())
                    }
                    .buttonStyle(.plain)
                }

                if !serverEmojis.isEmpty {
                    Button {
                        withAnimation(.easeOut(duration: 0.2)) { proxy.scrollTo("section:custom", anchor: .top) }
                    } label: {
                        Image(systemName: "sparkles")
                            .font(.icon(size: 14, weight: .semibold))
                            .foregroundColor(palette.accent)
                            .frame(width: 34, height: 30)
                            .background(palette.accentSoft, in: Capsule())
                    }
                    .buttonStyle(.plain)
                }

                ForEach(catalog.categories) { cat in
                    Button {
                        withAnimation(.easeOut(duration: 0.2)) { proxy.scrollTo("section:\(cat.id)", anchor: .top) }
                    } label: {
                        Text(cat.icon)
                            .font(.system(size: 17))
                            .frame(width: 34, height: 30)
                            .background(palette.surfaceElevated, in: Capsule())
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(.horizontal, 14)
        }
    }

    @ViewBuilder
    private var searchResultsContent: some View {
        let customHits = matchingServerEmojis
        let unicodeHits = searchUnicodeResults
        if customHits.isEmpty && unicodeHits.isEmpty {
            VStack(spacing: 8) {
                Image(systemName: "face.smiling")
                    .font(.icon(.title2))
                    .foregroundColor(palette.textMuted)
                Text(app.l10n.noEmojisFound)
                    .font(.ui(.subheadline))
                    .foregroundColor(palette.textMuted)
            }
            .frame(maxWidth: .infinity)
            .padding(.top, 48)
        } else {
            if !customHits.isEmpty {
                sectionHeader(app.l10n.serverEmojis)
                customEmojiGrid(customHits)
            }
            if !unicodeHits.isEmpty {
                LazyVGrid(columns: columns, spacing: 8) {
                    ForEach(unicodeHits, id: \.glyph) { entry in
                        unicodeEmojiButton(entry.glyph)
                    }
                }
            }
        }
    }

    @ViewBuilder
    private var browseContent: some View {
        if !visibleRecents.isEmpty {
            VStack(alignment: .leading, spacing: 8) {
                sectionHeader(app.l10n.recentEmojis)
                LazyVGrid(columns: columns, spacing: 8) {
                    ForEach(visibleRecents, id: \.self) { token in
                        if let customName = CustomEmoji.customTokenName(from: token),
                           let ce = customByName[customName] {
                            customEmojiButton(ce)
                        } else {
                            unicodeEmojiButton(token)
                        }
                    }
                }
            }
            .id("section:recents")
        }

        if !serverEmojis.isEmpty {
            VStack(alignment: .leading, spacing: 8) {
                sectionHeader(app.l10n.serverEmojis)
                customEmojiGrid(serverEmojis)
            }
            .id("section:custom")
        }

        ForEach(catalog.categories) { cat in
            VStack(alignment: .leading, spacing: 8) {
                sectionHeader(cat.title(isFrench: app.lang == .fr))
                LazyVGrid(columns: columns, spacing: 8) {
                    ForEach(cat.emojis, id: \.glyph) { entry in
                        unicodeEmojiButton(entry.glyph)
                    }
                }
            }
            .id("section:\(cat.id)")
        }
    }

    private func sectionHeader(_ title: String) -> some View {
        Text(title)
            .font(.ui(.caption, .semibold))
            .foregroundColor(palette.textMuted)
            .textCase(.uppercase)
    }

    private func customEmojiGrid(_ emojis: [CustomEmoji]) -> some View {
        LazyVGrid(columns: columns, spacing: 8) {
            ForEach(emojis) { emoji in
                customEmojiButton(emoji)
            }
        }
    }

    private func unicodeEmojiButton(_ glyph: String) -> some View {
        Button {
            pick(glyph)
        } label: {
            Text(glyph)
                .font(.system(size: 28))
                .frame(maxWidth: .infinity)
                .frame(height: 40)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    private func customEmojiButton(_ emoji: CustomEmoji) -> some View {
        Button {
            pick(emoji.token)
        } label: {
            Group {
                if let url = emoji.imageURL(serverBase: serverBase) {
                    CachedAsyncImage(url: url, maxPixelSize: 96) { image in
                        image.resizable().scaledToFit()
                    } placeholder: {
                        RoundedRectangle(cornerRadius: 6, style: .continuous)
                            .fill(palette.surfaceElevated)
                    }
                } else {
                    Text(emoji.token)
                        .font(.ui(.caption2))
                        .foregroundColor(palette.textSecondary)
                        .lineLimit(1)
                }
            }
            .frame(width: RooftopGlyph.emojiPicker, height: RooftopGlyph.emojiPicker)
            .frame(maxWidth: .infinity)
            .frame(height: 40)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(emoji.name)
    }

    private func pick(_ token: String) {
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        EmojiCatalog.recordRecent(token)
        recents = EmojiCatalog.recentEmojis()
        dismiss()
        onPick(token)
    }
}
