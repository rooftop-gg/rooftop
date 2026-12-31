import ImageIO
import SwiftUI
import UIKit

/// SOTA 2026 « Send to… » share destination picker for content shared from another app into Rooftop.
/// Opens full-height with a pinned cross-server search bar, compact auto-collapsing media strip,
/// unified recents + server filter pills, multi-recipient chips, and a sticky bottom caption+send bar.
struct SendToSheet: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette
    @Environment(\.dismiss) private var dismiss
    let payload: SharedIntakePayload

    private enum Field { case search, note }

    @State private var note: String
    @State private var files: [SharedIntakePayload.SharedFile]
    @State private var search = ""
    @State private var filter: SendFilter = .all
    @State private var chosen: [SendPlace] = []
    @State private var cachedSpaces: [String: [Channel]] = [:]
    @State private var thumbs: [URL: UIImage] = [:]
    @State private var sending = false
    @State private var progress: String?
    @State private var problem: String?
    /// The nonce of each message already tried, by what it is and where it goes.
    @State private var nonces: [String: String] = [:]
    @State private var appeared = false
    @FocusState private var focus: Field?

    init(payload: SharedIntakePayload) {
        self.payload = payload
        _note = State(initialValue: payload.texts.joined(separator: "\n"))
        _files = State(initialValue: payload.files)
    }

    private var isSearching: Bool {
        !search.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private var compactPreview: Bool {
        isSearching || focus == .search
    }

    var body: some View {
        let allPlaces = app.sendPlaces(files: !files.isEmpty, cachedSpaces: cachedSpaces)
        let shown = SendPlace.filtered(allPlaces, query: search, filter: filter)

        VStack(spacing: 0) {
            header
            searchBar
                .padding(.horizontal, 16)
                .padding(.bottom, 8)

            if !files.isEmpty || (payload.title?.isEmpty == false) {
                mediaStrip
                    .padding(.horizontal, 16)
                    .padding(.bottom, 8)
            }

            if !isSearching {
                filterBar
                    .padding(.bottom, 6)
            }

            Divider().background(palette.border)

            ScrollView {
                LazyVStack(alignment: .leading, spacing: 2) {
                    if !isSearching, filter == .all, !shown.isEmpty {
                        Text(app.l10n.t("Récents", "Recent"))
                            .font(.ui(.caption, .semibold))
                            .foregroundColor(palette.textMuted)
                            .padding(.horizontal, 4)
                            .padding(.top, 8)
                            .padding(.bottom, 4)
                            .accessibilityAddTraits(.isHeader)
                    }

                    ForEach(shown) { place in
                        row(place)
                    }

                    if shown.isEmpty {
                        VStack(spacing: 8) {
                            Image(systemName: "magnifyingglass")
                                .font(.icon(.title3))
                                .foregroundColor(palette.textMuted)
                            Text(app.l10n.t("Aucune destination disponible.", "No destination available."))
                                .font(.ui(.subheadline))
                                .foregroundColor(palette.textMuted)
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 40)
                    }
                }
                .padding(.horizontal, 14)
                .padding(.bottom, 12)
            }
            .id(filter)
            .scrollDismissesKeyboard(.interactively)
            .frame(maxHeight: .infinity)
            .disabled(sending)

            bottomDock
        }
        .background(palette.surface.ignoresSafeArea())
        .presentationDetents([.large])
        .presentationDragIndicator(.visible)
        .interactiveDismissDisabled(sending)
        .onAppear {
            guard !appeared else { return }
            appeared = true
            cachedSpaces = app.cachedChannelsBySpace()
            preselect(in: app.sendPlaces(files: !files.isEmpty, cachedSpaces: cachedSpaces))
        }
        .onChange(of: app.channels) { _ in
            cachedSpaces = app.cachedChannelsBySpace()
        }
        .task(id: files.map(\.url)) {
            await loadThumbnails(for: files)
        }
        .onDisappear(perform: leave)
    }

    // MARK: - Header & Pinned Search

    private var header: some View {
        HStack(spacing: 10) {
            Text(app.l10n.t("Envoyer à…", "Send to…"))
                .font(.ui(.headline, .bold))
                .foregroundColor(palette.textPrimary)
                .lineLimit(1)
                .accessibilityAddTraits(.isHeader)
            Spacer(minLength: 8)
            Button { dismiss() } label: {
                Image(systemName: "xmark")
                    .font(.icon(.callout, .medium))
                    .foregroundColor(palette.textSecondary)
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(sending)
            .accessibilityLabel(app.l10n.t("Fermer", "Close"))
            .accessibilityIdentifier("sheet-close")
        }
        .padding(.leading, 18)
        .padding(.trailing, 6)
        .padding(.top, 12)
        .padding(.bottom, 4)
    }

    private var searchBar: some View {
        HStack(spacing: 8) {
            Image(systemName: "magnifyingglass")
                .font(.icon(.callout, .medium))
                .foregroundColor(focus == .search ? palette.accent : palette.textMuted)
            TextField(
                app.l10n.t("Rechercher un salon ou un ami", "Search a channel or friend"),
                text: $search
            )
            .font(.ui(.callout))
            .foregroundColor(palette.textPrimary)
            .focused($focus, equals: .search)
            .autocorrectionDisabled()
            .textInputAutocapitalization(.never)
            .submitLabel(.search)
            .accessibilityIdentifier("send-to-search")
            if !search.isEmpty {
                Button {
                    search = ""
                } label: {
                    Image(systemName: "xmark.circle.fill")
                        .font(.icon(.callout))
                        .foregroundColor(palette.textMuted)
                        .frame(width: 30, height: 30)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(app.l10n.t("Effacer", "Clear"))
            }
        }
        .padding(.horizontal, 12)
        .frame(minHeight: 42)
        .background(palette.bg, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .stroke(focus == .search ? palette.accent : palette.border, lineWidth: focus == .search ? 1.5 : 1)
        )
    }

    // MARK: - Compact Auto-Collapsing Media Strip

    @ViewBuilder private var mediaStrip: some View {
        if compactPreview {
            HStack(spacing: 8) {
                if let first = files.first {
                    if first.isImage, let picture = thumbs[first.url] {
                        Image(uiImage: picture)
                            .resizable()
                            .scaledToFill()
                            .frame(width: 24, height: 24)
                            .clipShape(RoundedRectangle(cornerRadius: 6, style: .continuous))
                    } else {
                        Image(systemName: first.isVideo ? "film.fill" : (first.isAudio ? "waveform" : "doc.fill"))
                            .font(.icon(.caption, .semibold))
                            .foregroundColor(palette.accent)
                    }
                    Text(files.count == 1 ? first.name : "\(files.count) \(app.l10n.t("fichiers", "files"))")
                        .font(.ui(.caption, .medium))
                        .foregroundColor(palette.textSecondary)
                        .lineLimit(1)
                } else if let title = payload.title, !title.isEmpty {
                    Image(systemName: "link")
                        .font(.icon(.caption))
                        .foregroundColor(palette.accent)
                    Text(title)
                        .font(.ui(.caption, .medium))
                        .foregroundColor(palette.textSecondary)
                        .lineLimit(1)
                }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 6)
            .background(palette.surfaceElevated, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        } else {
            HStack(spacing: 10) {
                if files.count == 1, let only = files.first {
                    mediaThumb(only)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(only.name)
                            .font(.ui(.footnote, .semibold))
                            .foregroundColor(palette.textPrimary)
                            .lineLimit(1)
                        if only.size > 0 {
                            Text(ByteCountFormatter.string(fromByteCount: only.size, countStyle: .file))
                                .font(.ui(.caption2))
                                .foregroundColor(palette.textMuted)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                } else if files.count > 1 {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 8) {
                            ForEach(files) { file in
                                mediaThumb(file)
                            }
                        }
                    }
                } else if let title = payload.title, !title.isEmpty {
                    Text(title)
                        .font(.ui(.footnote, .semibold))
                        .foregroundColor(palette.textPrimary)
                        .lineLimit(2)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            .padding(8)
            .background(palette.surfaceElevated, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        }
    }

    private func mediaThumb(_ file: SharedIntakePayload.SharedFile) -> some View {
        ZStack(alignment: .topTrailing) {
            Group {
                if file.isImage, let picture = thumbs[file.url] {
                    Image(uiImage: picture)
                        .resizable()
                        .scaledToFill()
                } else {
                    ZStack {
                        palette.surfaceHighlight
                        Image(systemName: file.isVideo ? "film.fill" : (file.isAudio ? "waveform" : "doc.fill"))
                            .font(.icon(.callout))
                            .foregroundColor(palette.accent)
                    }
                }
            }
            .frame(width: 48, height: 48)
            .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
            .accessibilityLabel(file.name)

            if files.count > 1 {
                Button {
                    files.removeAll { $0.id == file.id }
                } label: {
                    Image(systemName: "xmark.circle.fill")
                        .font(.icon(.footnote))
                        .symbolRenderingMode(.palette)
                        .foregroundStyle(.white, .black.opacity(0.65))
                        .padding(2)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(app.l10n.t("Retirer", "Remove"))
            }
        }
    }

    // MARK: - Server / Scope Filter Bar

    private var filterBar: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
                filterPill(app.l10n.t("Récents", "Recent"), active: filter == .all) {
                    filter = .all
                }
                filterPill(app.l10n.t("Messages", "Messages"), active: filter == .direct) {
                    filter = .direct
                }
                ForEach(app.orderedSpaces) { space in
                    let slug = space.slug.lowercased()
                    filterPill(space.name, active: filter == .server(slug)) {
                        filter = .server(slug)
                        if (cachedSpaces[slug] ?? []).isEmpty {
                            app.selectSpace(slug: space.slug)
                        }
                    }
                }
            }
            .padding(.horizontal, 16)
        }
    }

    private func filterPill(_ label: String, active: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(label)
                .font(.ui(.footnote, .semibold))
                .foregroundColor(active ? .white : palette.textSecondary)
                .lineLimit(1)
                .padding(.horizontal, 12)
                .frame(minHeight: 32)
                .background(active ? palette.accent : palette.surfaceElevated, in: Capsule())
                .overlay(Capsule().stroke(active ? palette.accent : palette.border, lineWidth: 1))
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(active ? .isSelected : [])
    }

    // MARK: - Destination Row

    private func row(_ place: SendPlace) -> some View {
        let on = chosen.contains(where: { $0.destination == place.destination })
        return Button {
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
            problem = nil
            if on {
                chosen.removeAll { $0.destination == place.destination }
            } else {
                chosen.append(place)
                if isSearching {
                    search = ""
                }
            }
        } label: {
            HStack(spacing: 12) {
                if let friend = place.friend {
                    RooftopAvatarView(
                        name: place.name,
                        avatarID: friend.avatar,
                        isHome: true,
                        colorHex: friend.color,
                        size: 38,
                        status: friend.effectiveStatus
                    )
                } else if place.group {
                    if let icon = place.groupIcon, !icon.isEmpty {
                        RooftopAvatarView(name: place.name, avatarID: icon, isHome: true, size: 38)
                    } else {
                        Image(systemName: "person.2.fill")
                            .font(.icon(.callout, .medium))
                            .foregroundColor(palette.textSecondary)
                            .frame(width: 38, height: 38)
                            .background(palette.surfaceHighlight, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    }
                } else {
                    Image(systemName: "number")
                        .font(.icon(.callout, .semibold))
                        .foregroundColor(on ? palette.accentText : palette.textSecondary)
                        .frame(width: 38, height: 38)
                        .background(on ? palette.accentSoft : palette.surfaceHighlight, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                }

                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 5) {
                        Text(place.serverSlug != nil ? "#\(place.name)" : place.name)
                            .font(.ui(.subheadline, .semibold))
                            .foregroundColor(palette.textPrimary)
                            .lineLimit(1)
                        if place.encrypted {
                            Image(systemName: "lock.shield.fill")
                                .font(.icon(.caption2))
                                .foregroundColor(palette.success)
                        }
                    }
                    Text(place.sub)
                        .font(.ui(.caption))
                        .foregroundColor(palette.textMuted)
                        .lineLimit(1)
                }

                Spacer(minLength: 8)

                Image(systemName: on ? "checkmark.circle.fill" : "circle")
                    .font(.icon(.title3))
                    .symbolRenderingMode(.palette)
                    .foregroundStyle(on ? .white : palette.border, palette.accent)
            }
            .padding(.horizontal, 8)
            .frame(minHeight: 52)
            .background(on ? palette.surfaceElevated : Color.clear, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(on ? [.isButton, .isSelected] : .isButton)
    }

    // MARK: - Sticky Bottom Caption + Send Dock

    private var bottomDock: some View {
        VStack(alignment: .leading, spacing: 8) {
            Divider().background(palette.border)

            if !chosen.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        ForEach(chosen) { place in
                            HStack(spacing: 5) {
                                Text(place.serverSlug != nil ? "#\(place.name)" : place.name)
                                    .font(.ui(.caption, .semibold))
                                    .foregroundColor(palette.accentText)
                                    .lineLimit(1)
                                Button {
                                    chosen.removeAll { $0.destination == place.destination }
                                } label: {
                                    Image(systemName: "xmark")
                                        .font(.icon(size: 10, weight: .bold))
                                        .foregroundColor(palette.accentText)
                                }
                                .buttonStyle(.plain)
                                .accessibilityLabel(app.l10n.t("Retirer", "Remove"))
                            }
                            .padding(.horizontal, 10)
                            .padding(.vertical, 5)
                            .background(palette.accentSoft, in: Capsule())
                        }
                    }
                    .padding(.horizontal, 16)
                }
            }

            if let problem {
                Text(problem)
                    .font(.ui(.caption))
                    .foregroundColor(palette.dangerText)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, 16)
            } else if let progress {
                Text(progress)
                    .font(.ui(.caption))
                    .foregroundColor(palette.textSecondary)
                    .lineLimit(1)
                    .padding(.horizontal, 16)
            }

            HStack(alignment: .bottom, spacing: 8) {
                TextField(
                    app.l10n.t("Ajouter un message", "Add a message"),
                    text: $note,
                    axis: .vertical
                )
                .font(.ui(.callout))
                .foregroundColor(palette.textPrimary)
                .lineLimit(1...3)
                .focused($focus, equals: .note)
                .padding(.horizontal, 12)
                .padding(.vertical, 9)
                .frame(minHeight: 40)
                .background(palette.bg, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 20, style: .continuous)
                        .stroke(focus == .note ? palette.accent : palette.border, lineWidth: focus == .note ? 1.5 : 1)
                )
                .onChange(of: note) { now in
                    let kept = ServerText.cut(now, RooftopConfig.messageMaxChars)
                    if kept != now { note = kept }
                }
                .accessibilityIdentifier("send-to-note")

                Button(action: send) {
                    HStack(spacing: 5) {
                        if sending {
                            ProgressView().tint(.white)
                        } else {
                            Image(systemName: "paperplane.fill")
                                .font(.icon(.callout, .semibold))
                            if chosen.count > 1 {
                                Text("\(chosen.count)")
                                    .font(.ui(.footnote, .bold))
                            }
                        }
                    }
                    .foregroundColor(.white)
                    .padding(.horizontal, chosen.count > 1 ? 14 : 0)
                    .frame(minWidth: 44, minHeight: 44)
                    .background(chosen.isEmpty ? palette.surfaceHighlight : palette.accent, in: Capsule())
                }
                .buttonStyle(.plain)
                .disabled(chosen.isEmpty || sending)
                .opacity(chosen.isEmpty ? 0.55 : 1)
                .accessibilityLabel(goLabel)
                .accessibilityIdentifier("send-to-go")
            }
            .padding(.horizontal, 14)
            .padding(.bottom, 10)
        }
        .background(palette.surface)
    }

    private var goLabel: String {
        guard !chosen.isEmpty else { return app.l10n.send }
        return app.l10n.t("Envoyer à {0}", "Send to {0}")
            .replacingOccurrences(of: "{0}", with: chosen.map(\.destination.title).joined(separator: ", "))
    }

    private func preselect(in places: [SendPlace]) {
        guard let raw = payload.suggestedTarget, !raw.isEmpty else { return }
        let id = raw.hasPrefix("dm:") ? String(raw.dropFirst(3)) : raw
        if let place = places.first(where: { if case .direct(id, _, _) = $0.destination { return true }; return false }) {
            chosen = [place]
        }
    }

    // MARK: - Sending (including cross-server destinations)

    private func leave() {
        ShareIntake.forgetFiles(payload.files.map(\.url))
    }

    private func nonce(_ key: String) -> String {
        if let known = nonces[key] { return known }
        let fresh = UUID().uuidString
        nonces[key] = fresh
        return fresh
    }

    private func send() {
        guard !chosen.isEmpty, !sending else { return }
        guard !MessageLength.isOver(note) else { problem = MessageLength.refusal(app.l10n); return }
        focus = nil
        sending = true
        problem = nil
        let targets = chosen
        let sender = app.myAccountID
        Task {
            var failed: [SendPlace] = []
            for place in targets {
                progress = app.l10n.t("Envoi…", "Sending…") + " " + place.destination.title
                do {
                    try await send(to: place, as: sender)
                    app.store.rememberSentPlace(place.destination.id)
                    if case .direct(let targetID, let title, let isGroup) = place.destination {
                        ShareIntake.donateRecipientSuggestion(targetID: targetID, displayName: title, isGroup: isGroup)
                    }
                } catch {
                    failed.append(place)
                    problem = (error as? NotTaken)?.words ?? error.localizedDescription
                }
            }
            sending = false
            progress = nil
            chosen = failed
            if failed.count < targets.count {
                let reached = targets
                    .filter { t in !failed.contains(where: { $0.destination == t.destination }) }
                    .map(\.destination.title)
                    .joined(separator: ", ")
                app.showToast(app.l10n.t("Envoyé à {0}", "Sent to {0}").replacingOccurrences(of: "{0}", with: reached))
            }
            if failed.isEmpty { dismiss() }
        }
    }

    private struct NotTaken: Error { let words: String }

    private func send(to place: SendPlace, as sender: String) async throws {
        let dest = place.destination
        let refused = NotTaken(
            words: app.l10n.t("{0} n'a pas reçu le message.", "{0} did not get the message.")
                .replacingOccurrences(of: "{0}", with: dest.title)
        )
        guard await app.ensureConnectedForSend(destination: dest, serverSlug: place.serverSlug, needsUpload: !files.isEmpty) else {
            throw refused
        }
        var sent: [String] = []
        for file in files {
            do {
                let ready = try await app.sendable(file.url, name: file.name, mimeType: file.mimeType)
                sent.append(try await app.uploadAttachment(for: dest, data: ready.data, filename: ready.name, mimeType: ready.mimeType).id)
            } catch {
                app.api.reportError(whereTag: "send_to", error: error, context: "upload_failed")
                throw error
            }
        }
        // Signed out meanwhile: what is left never goes out as the next account.
        guard app.myAccountID == sender else { throw refused }
        let key = ([dest.id, "0", note] + files.map(\.id.uuidString)).joined(separator: "\n")
        guard await app.sendMessageConfirmed(to: dest, text: note, files: sent, nonce: nonce(key)) else {
            throw refused
        }
    }

    /// Decodes small off-main-thread thumbnails once per file URL so typing in search never re-decodes 4K photos.
    private func loadThumbnails(for list: [SharedIntakePayload.SharedFile]) async {
        let missing = list.filter { $0.isImage && thumbs[$0.url] == nil }
        guard !missing.isEmpty else { return }
        let urls = missing.map(\.url)
        let decoded = await Task.detached(priority: .userInitiated) { () -> [URL: UIImage] in
            var out: [URL: UIImage] = [:]
            for url in urls {
                if let img = Self.downsampledThumbnail(at: url, maxPixelSize: 160) {
                    out[url] = img
                }
            }
            return out
        }.value
        guard !Task.isCancelled else { return }
        for (url, img) in decoded {
            thumbs[url] = img
        }
    }

    private nonisolated static func downsampledThumbnail(at url: URL, maxPixelSize: CGFloat) -> UIImage? {
        let opts: [CFString: Any] = [kCGImageSourceShouldCache: false]
        guard let src = CGImageSourceCreateWithURL(url as CFURL, opts as CFDictionary) else {
            return UIImage(contentsOfFile: url.path)
        }
        let thumbOpts: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: maxPixelSize,
        ]
        if let cg = CGImageSourceCreateThumbnailAtIndex(src, 0, thumbOpts as CFDictionary) {
            return UIImage(cgImage: cg)
        }
        return UIImage(contentsOfFile: url.path)
    }
}
