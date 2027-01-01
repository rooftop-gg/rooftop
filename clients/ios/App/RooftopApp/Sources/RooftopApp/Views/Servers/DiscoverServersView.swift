import SwiftUI
import UIKit

private let descriptionTag = try! NSRegularExpression(pattern: #"\[(accent|green|gold):([^\[\]]+)\]"#)

struct DirectoryDescription: View {
    @Environment(\.rooftopPalette) private var palette
    let raw: String

    var body: some View {
        Text(formatted)
    }

    private var formatted: AttributedString {
        let source = raw as NSString
        var result = AttributedString()
        var offset = 0
        for match in descriptionTag.matches(in: raw, range: NSRange(location: 0, length: source.length)) {
            result.append(AttributedString(source.substring(with: NSRange(location: offset, length: match.range.location - offset))))
            var label = AttributedString(source.substring(with: match.range(at: 2)))
            switch source.substring(with: match.range(at: 1)) {
            case "green": label.foregroundColor = palette.success
            case "gold": label.foregroundColor = palette.warning
            default: label.foregroundColor = palette.accentSoft
            }
            result.append(label)
            offset = NSMaxRange(match.range)
        }
        result.append(AttributedString(source.substring(from: offset)))
        return result
    }
}

/// Full-screen native public server directory (`/list`), opened from the rail globe button.
struct DiscoverServersView: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette
    @Environment(\.dismiss) private var dismiss

    var onOpenAddServer: (() -> Void)? = nil

    @State private var query = ""
    @State private var sort: AddServer.DiscoverSort = .active
    @State private var activeTag: String? = nil
    @State private var tries = 0
    @State private var leaving: PlaceDeparture.Ask?

    private struct SearchKey: Equatable { var words: String; var tries: Int }

    private var mine: Set<String> {
        AddServer.mine(app.spaces, leftOfficial: app.hubLeft)
    }

    private var result: AddServer.DiscoverResult {
        AddServer.discover(app.discoverPlaces, query: query, sort: sort, tag: activeTag)
    }

    private var summaryText: String {
        if app.discoverLoad == .loading && app.discoverPlaces.isEmpty {
            return app.l10n.t("Chargement…", "Loading…")
        }
        let srvWord = result.totalServers == 1
            ? app.l10n.t("serveur public", "public server")
            : app.l10n.t("serveurs publics", "public servers")
        var parts = ["\(result.totalServers) \(srvWord)"]
        if result.totalOnline > 0 {
            parts.append("\(result.totalOnline) \(app.l10n.online.lowercased())")
        }
        if result.totalVoice > 0 {
            parts.append("\(result.totalVoice) \(app.l10n.t("en vocal", "in voice"))")
        }
        return parts.joined(separator: " · ")
    }

    var body: some View {
        ScrollViewReader { proxy in
            List {
                controlsSection
                    .id("discover-top")
                listSection
            }
            .listStyle(.insetGrouped)
            .scrollContentBackground(.hidden)
            .scrollDismissesKeyboard(.interactively)
            .background(palette.bg)
            .onChange(of: sort) { _ in
                proxy.scrollTo("discover-top", anchor: .top)
            }
            .onChange(of: activeTag) { _ in
                proxy.scrollTo("discover-top", anchor: .top)
            }
        }
        .navigationTitle(app.l10n.t("Découvrir", "Discover"))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .principal) {
                HStack(spacing: 6) {
                    Text(app.l10n.t("Découvrir", "Discover"))
                        .font(.ui(.headline, .semibold))
                        .foregroundColor(palette.textPrimary)
                }
            }
            if let onOpenAddServer {
                ToolbarItem(placement: .navigationBarTrailing) {
                    Button {
                        onOpenAddServer()
                    } label: {
                        Image(systemName: "plus")
                            .font(.icon(size: 16, weight: .semibold))
                    }
                    .accessibilityLabel(app.l10n.t("Ajouter un serveur", "Add a server"))
                }
            }
        }
        .safeAreaInset(edge: .bottom) {
            if app.voice.session != nil { Color.clear.frame(height: 64) }
        }
        .refreshable {
            await app.loadDiscoverPlaces(query: query)
        }
        .task(id: SearchKey(words: query.trimmingCharacters(in: .whitespacesAndNewlines), tries: tries)) {
            await app.loadDiscoverPlaces(query: query)
        }
        .asksBeforeLeaving($leaving)
    }

    private var controlsSection: some View {
        Section {
            HStack(spacing: 10) {
                Image(systemName: "magnifyingglass")
                    .font(.icon(size: 15, weight: .semibold))
                    .foregroundColor(palette.accent)
                TextField(app.l10n.t("Rechercher un serveur", "Search servers"), text: $query)
                    .foregroundColor(palette.textPrimary)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .submitLabel(.search)
                if !query.isEmpty {
                    Button {
                        query = ""
                    } label: {
                        Image(systemName: "xmark.circle.fill")
                            .foregroundColor(palette.textMuted)
                    }
                    .buttonStyle(.plain)
                } else if app.discoverLoad == .loading && !app.discoverPlaces.isEmpty {
                    ProgressView().tint(palette.accent)
                }
            }

            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    sortPill(.active, label: app.l10n.t("Actifs", "Active"))
                    let voiceLabel = result.totalVoice > 0
                        ? "\(app.l10n.t("En vocal", "In voice")) (\(result.totalVoice))"
                        : app.l10n.t("En vocal", "In voice")
                    sortPill(.voice, label: voiceLabel)
                    sortPill(.popular, label: app.l10n.t("Populaires", "Popular"))
                }
                .padding(.vertical, 2)
            }
            .listRowInsets(EdgeInsets(top: 6, leading: 14, bottom: 6, trailing: 14))

            if !result.tags.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        tagPill(nil, label: app.l10n.t("Tous les tags", "All tags"))
                        ForEach(result.tags, id: \.self) { tag in
                            tagPill(tag, label: "#\(tag)")
                        }
                    }
                    .padding(.vertical, 2)
                }
                .listRowInsets(EdgeInsets(top: 4, leading: 14, bottom: 6, trailing: 14))
            }
        } footer: {
            Text(summaryText)
                .font(.ui(.footnote))
                .foregroundColor(palette.textMuted)
        }
        .listRowBackground(palette.surface)
    }

    private var listSection: some View {
        Section {
            ForEach(result.rows) { place in
                let joined = mine.contains(place.slug.lowercased())
                let act = joined ? app.l10n.t("Ouvrir", "Open") : app.l10n.join
                HStack(spacing: 4) {
                    serverRow(place, joined: joined, act: act)
                    if joined, app.leaveAsk(place.slug) != nil {
                        Menu {
                            LeaveServerItem(slug: place.slug, asking: $leaving)
                        } label: {
                            Image(systemName: "ellipsis")
                                .font(.icon(size: 16, weight: .semibold))
                                .foregroundColor(palette.textSecondary)
                                .frame(width: 32, height: 44)
                                .contentShape(Rectangle())
                        }
                        .accessibilityLabel("\(app.l10n.t("Plus", "More")), \(place.name)")
                    }
                }
            }
            if result.rows.isEmpty {
                switch app.discoverLoad {
                case .loading:
                    HStack {
                        Text(app.l10n.t("Chargement…", "Loading…"))
                            .font(.ui(.subheadline))
                            .foregroundColor(palette.textMuted)
                        Spacer()
                        ProgressView().tint(palette.accent)
                    }
                case .failed:
                    HStack {
                        Text(app.l10n.t("La liste ne s'est pas chargée.", "The list did not load."))
                            .font(.ui(.subheadline))
                            .foregroundColor(palette.textMuted)
                        Spacer()
                        Button(app.l10n.t("Réessayer", "Retry")) { tries += 1 }
                            .font(.ui(.subheadline, .semibold))
                            .foregroundColor(palette.accent)
                    }
                case .ready:
                    let hasFilters = !query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || sort != .active || activeTag != nil
                    let msg = sort == .voice && query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && activeTag == nil
                        ? app.l10n.t("Aucun serveur en vocal pour l'instant.", "No server currently in voice.")
                        : app.l10n.t("Aucun serveur public trouvé.", "No public server found.")
                    VStack(alignment: .leading, spacing: 8) {
                        Text(msg)
                            .font(.ui(.subheadline))
                            .foregroundColor(palette.textMuted)
                        if hasFilters {
                            Button(app.l10n.t("Effacer les filtres", "Clear filters")) {
                                query = ""
                                sort = .active
                                activeTag = nil
                            }
                            .font(.ui(.subheadline, .semibold))
                            .foregroundColor(palette.accent)
                        }
                    }
                    .padding(.vertical, 4)
                }
            }
        }
        .listRowBackground(palette.surface)
    }

    private func sortPill(_ kind: AddServer.DiscoverSort, label: String) -> some View {
        let on = sort == kind
        return Button {
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
            sort = kind
        } label: {
            Text(label)
                .font(.ui(.footnote, .semibold))
                .foregroundColor(on ? .white : palette.textSecondary)
                .padding(.horizontal, 12)
                .padding(.vertical, 6)
                .background(on ? palette.accent : palette.surfaceElevated, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
        }
        .buttonStyle(.plain)
    }

    private func tagPill(_ value: String?, label: String) -> some View {
        let on = (value == nil && activeTag == nil) || (value != nil && activeTag?.lowercased() == value?.lowercased())
        return Button {
            if let value {
                activeTag = on ? nil : value
            } else {
                activeTag = nil
            }
        } label: {
            Text(label)
                .font(.ui(.caption, .medium))
                .foregroundColor(on ? palette.accent : palette.textSecondary)
                .padding(.horizontal, 10)
                .padding(.vertical, 5)
                .background(
                    on ? palette.accent.opacity(0.18) : palette.surfaceElevated,
                    in: Capsule()
                )
        }
        .buttonStyle(.plain)
    }

    private func serverRow(_ place: PublicPlace, joined: Bool, act: String) -> some View {
        Button {
            app.openPublicServer(place.slug)
            dismiss()
        } label: {
            HStack(spacing: 12) {
                logo(place)
                VStack(alignment: .leading, spacing: 3) {
                    HStack(spacing: 6) {
                        Text(place.name)
                            .font(.ui(.body, .semibold))
                            .foregroundColor(palette.textPrimary)
                            .lineLimit(1)
                        if place.slug == AddServer.official {
                            Text(app.l10n.t("Officiel", "Official"))
                                .font(.ui(.caption2, .semibold))
                                .foregroundColor(palette.accent)
                                .padding(.horizontal, 6)
                                .padding(.vertical, 1)
                                .background(palette.accent.opacity(0.16), in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                        }
                    }
                    if !place.about.isEmpty {
                        DirectoryDescription(raw: place.about)
                            .font(.ui(.footnote))
                            .foregroundColor(palette.textSecondary)
                            .lineLimit(1)
                    }
                    HStack(spacing: 8) {
                        if place.voice > 0 {
                            Label("\(place.voice) \(app.l10n.t("en vocal", "in voice"))", systemImage: "speaker.wave.2.fill")
                                .font(.ui(.caption, .semibold))
                                .foregroundColor(palette.success)
                        }
                        if place.members > 0 || place.online > 0 {
                            Text("\(place.online) \(app.l10n.online.lowercased()) · \(place.members) \(app.l10n.members.lowercased())")
                                .font(.ui(.caption))
                                .foregroundColor(palette.textMuted)
                                .lineLimit(1)
                        }
                    }
                }
                Spacer(minLength: 8)
                Text(act)
                    .font(.ui(.footnote, .semibold))
                    .foregroundColor(joined ? palette.textPrimary : .white)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 6)
                    .background(
                        joined ? palette.surfaceElevated : palette.accent,
                        in: RoundedRectangle(cornerRadius: 8, style: .continuous)
                    )
            }
            .padding(.vertical, 2)
            .contentShape(Rectangle())
        }
        // Its own touch, beside the menu of the line.
        .buttonStyle(.plain)
    }

    private func logo(_ place: PublicPlace) -> some View {
        Group {
            if let icon = place.icon, !icon.isEmpty, let url = RooftopConfig.fileURL(fileID: icon, serverBase: place.address, isHome: false) {
                CachedAsyncImage(url: url) { $0.resizable().scaledToFill() } placeholder: { initial(place) }
            } else if place.slug == AddServer.official {
                RooftopLogoMark(size: 40)
            } else {
                initial(place)
            }
        }
        .frame(width: 40, height: 40)
        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
        .accessibilityHidden(true)
    }

    private func initial(_ place: PublicPlace) -> some View {
        Text(place.name.trimmingCharacters(in: .whitespacesAndNewlines).prefix(1).uppercased())
            .font(.ui(.body, .bold))
            .foregroundColor(palette.textPrimary)
            .frame(width: 40, height: 40)
            .background(palette.surfaceElevated)
    }
}
