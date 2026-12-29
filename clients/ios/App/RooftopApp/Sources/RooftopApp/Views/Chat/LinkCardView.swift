import SwiftUI

/// Previews already asked for, so that scrolling back over a link asks nothing again.
final class LinkPreviewCache: @unchecked Sendable {
    static let shared = LinkPreviewCache()

    final class Entry {
        let preview: LinkPreview?
        let at = Date()

        init(preview: LinkPreview?) {
            self.preview = preview
        }
    }

    private let cache = NSCache<NSURL, Entry>()

    init() {
        cache.countLimit = 300
    }

    /// Kept while the app runs; a link without a preview is asked again after a minute.
    func entry(for url: URL) -> Entry? {
        guard let entry = cache.object(forKey: url as NSURL) else { return nil }
        if entry.preview == nil && Date().timeIntervalSince(entry.at) > 60 { return nil }
        return entry
    }

    func insert(_ preview: LinkPreview?, for url: URL) {
        cache.setObject(Entry(preview: preview), forKey: url as NSURL)
    }
}

/// The card of a message's link: its site, title and picture. It is drawn at once from the link alone and never changes
/// height when the server answers, so the list does not jump.
struct LinkCardView: View {
    let url: URL

    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette
    @Environment(\.openURL) private var openURL
    @ScaledMetric private var height: CGFloat = 64
    @State private var preview: LinkPreview?

    init(url: URL) {
        self.url = url
        _preview = State(initialValue: LinkPreviewCache.shared.entry(for: url)?.preview)
    }

    private var host: String {
        let full = url.host ?? ""
        return full.hasPrefix("www.") ? String(full.dropFirst(4)) : full
    }

    private var imageURL: URL? {
        guard let raw = preview?.image, raw.hasPrefix("https://") else { return nil }
        return URL(string: raw)
    }

    var body: some View {
        Button {
            openURL(url)
        } label: {
            HStack(spacing: 10) {
                CachedAsyncImage(url: imageURL, maxPixelSize: RooftopImageDecoder.avatarMaxPixelSize) { image in
                    image.resizable().scaledToFill()
                } placeholder: {
                    Image(systemName: "link")
                        .font(.icon(size: 16, weight: .semibold))
                        .foregroundColor(palette.textMuted)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        .background(palette.surfaceHighlight)
                }
                .frame(width: height - 16, height: height - 16)
                .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))

                VStack(alignment: .leading, spacing: 2) {
                    Text(preview?.siteName ?? host)
                        .font(.ui(.caption2, .semibold))
                        .foregroundColor(palette.accentText)
                    Text(preview?.title ?? "\(host)\(url.path)")
                        .font(.ui(.footnote, .semibold))
                        .foregroundColor(palette.textPrimary)
                    if let about = preview?.description, !about.isEmpty {
                        Text(about)
                            .font(.ui(.caption2))
                            .foregroundColor(palette.textMuted)
                    }
                }
                .lineLimit(1)
                Spacer(minLength: 0)
            }
            .padding(8)
            .frame(maxWidth: 320)
            .frame(height: height)
            .background(palette.surfaceElevated, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(palette.border, lineWidth: 1))
        }
        .buttonStyle(.plain)
        .task {
            guard LinkPreviewCache.shared.entry(for: url) == nil else { return }
            let found = await app.api.linkPreview(for: url)
            guard !Task.isCancelled else { return }
            LinkPreviewCache.shared.insert(found, for: url)
            preview = found
        }
    }
}
