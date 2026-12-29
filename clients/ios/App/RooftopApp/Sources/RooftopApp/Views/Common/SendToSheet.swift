import SwiftUI
import UIKit

/// « Send to… »: destination picker for content shared from another app into Rooftop. It closes once the server took
/// everything; what did not leave stays chosen, and sending again never writes it twice.
struct SendToSheet: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette
    @Environment(\.dismiss) private var dismiss
    let payload: SharedIntakePayload

    private enum Field { case note, search }

    @State private var note: String
    @State private var files: [SharedIntakePayload.SharedFile]
    @State private var search = ""
    @State private var all = false
    @State private var chosen: [ChatDestination] = []
    @State private var sending = false
    @State private var progress: String?
    @State private var problem: String?
    /// The nonce of each message already tried, by what it is and where it goes.
    @State private var nonces: [String: String] = [:]
    @State private var appeared = false
    @FocusState private var focus: Field?

    private static let recents = 8

    init(payload: SharedIntakePayload) {
        self.payload = payload
        _note = State(initialValue: payload.texts.joined(separator: "\n"))
        _files = State(initialValue: payload.files)
    }

    var body: some View {
        let places = app.sendPlaces(files: !files.isEmpty)
        SheetPage(title: app.l10n.t("Envoyer à…", "Send to…"), held: sending) {
            VStack(alignment: .leading, spacing: 12) {
                goes
                SheetField(label: app.l10n.t("Ajouter un message", "Add a message"), text: $note, max: RooftopConfig.messageMaxChars, lines: 5, focused: focus == .note)
                    .focused($focus, equals: .note)
                    .accessibilityIdentifier("send-to-note")
                SheetField(label: app.l10n.t("Rechercher un salon ou un ami", "Search a channel or friend"), text: $search, max: 80, focused: focus == .search)
                    .focused($focus, equals: .search)
                    .autocorrectionDisabled()
                    .textInputAutocapitalization(.never)
                    .accessibilityIdentifier("send-to-search")
                if app.orderedSpaces.count > 1 { servers }
                list(places)
            }
            .disabled(sending)
        } foot: {
            VStack(alignment: .leading, spacing: 8) {
                if let problem {
                    Text(problem).font(.ui(.footnote)).foregroundColor(palette.dangerText).fixedSize(horizontal: false, vertical: true)
                } else if let progress {
                    Text(progress).font(.ui(.footnote)).foregroundColor(palette.textSecondary).lineLimit(1)
                }
                CardButton(go, "paperplane", .main, busy: sending, action: send)
                    .disabled(chosen.isEmpty)
                    .opacity(chosen.isEmpty ? 0.5 : 1)
                    .accessibilityIdentifier("send-to-go")
            }
            .padding(.top, 8)
        }
        .onAppear {
            guard !appeared else { return }
            appeared = true
            preselect()
        }
        .onDisappear(perform: leave)
        // Only the server on screen is written to: what was chosen on the one before is let go.
        .onChange(of: app.activeServerURL) { now in
            chosen.removeAll { if case .channel(let server, _, _) = $0 { return server != now }; return false }
        }
    }

    // MARK: - What goes

    @ViewBuilder private var goes: some View {
        if files.count == 1, let only = files.first {
            tile(only, height: 160).frame(maxWidth: .infinity)
        } else if !files.isEmpty {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) { ForEach(files) { tile($0, height: 110) } }
            }
        }
        if let title = payload.title, !title.isEmpty {
            Text(title).font(.ui(.subheadline, .semibold)).foregroundColor(palette.textPrimary).lineLimit(2)
        }
    }

    private func tile(_ file: SharedIntakePayload.SharedFile, height: CGFloat) -> some View {
        Group {
            if file.isImage, let picture = UIImage(contentsOfFile: file.url.path) {
                Image(uiImage: picture)
                    .resizable()
                    .scaledToFit()
                    .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                    .frame(height: height)
                    .accessibilityLabel(file.name)
            } else {
                // A picture says what it is; a file has only its name.
                HStack(spacing: 10) {
                    Image(systemName: file.isVideo ? "film.fill" : (file.isAudio ? "waveform" : "doc.fill")).font(.icon(.title3)).foregroundColor(palette.accent)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(file.name).font(.ui(.subheadline, .semibold)).foregroundColor(palette.textPrimary).lineLimit(1)
                        if file.size > 0 {
                            Text(ByteCountFormatter.string(fromByteCount: file.size, countStyle: .file)).font(.ui(.caption)).foregroundColor(palette.textMuted)
                        }
                    }
                }
                .padding(14)
                .frame(maxWidth: 260)
                .background(palette.surfaceElevated, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            }
        }
        .overlay(alignment: .topTrailing) {
            if files.count > 1 {
                Button { files.removeAll { $0.id == file.id } } label: {
                    Image(systemName: "xmark.circle.fill")
                        .font(.icon(.title3))
                        .symbolRenderingMode(.palette)
                        .foregroundStyle(.white, .black.opacity(0.55))
                        .padding(6)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(app.l10n.t("Retirer", "Remove"))
            }
        }
    }

    // MARK: - Where

    private var servers: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(app.orderedSpaces) { space in
                    SheetChip(label: space.name, on: space.slug.caseInsensitiveCompare(app.selectedSpaceSlug) == .orderedSame) { app.selectSpace(slug: space.slug) }
                }
            }
            .padding(.horizontal, 1)
        }
    }

    @ViewBuilder private func list(_ places: [SendPlace]) -> some View {
        let asked = !search.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        let found = places.filter { $0.matches(search) }
        let talks = found.filter { $0.friend != nil || $0.group }
        let cut = !asked && !all && talks.count > Self.recents
        VStack(alignment: .leading, spacing: 2) {
            if !asked, !found.isEmpty { SheetHeading(app.l10n.t("Récents", "Recent")).padding(.bottom, 2) }
            ForEach(cut ? Array(talks.prefix(Self.recents)) : talks, content: row)
            if cut {
                QuietButton(app.l10n.t("Tout voir", "See all"), "chevron.down", wide: true) { all = true }
            }
            ForEach(found.filter { $0.friend == nil && !$0.group }, content: row)
            if found.isEmpty {
                Text(app.l10n.t("Aucune destination disponible.", "No destination available."))
                    .font(.ui(.subheadline))
                    .foregroundColor(palette.textMuted)
                    .frame(maxWidth: .infinity, minHeight: 64)
            }
        }
    }

    private func row(_ place: SendPlace) -> some View {
        let on = chosen.contains(place.destination)
        return Button {
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
            problem = nil
            if on { chosen.removeAll { $0 == place.destination } } else { chosen.append(place.destination) }
        } label: {
            HStack(spacing: 11) {
                if let friend = place.friend {
                    RooftopAvatarView(name: friend.name, avatarID: friend.avatar, isHome: true, colorHex: friend.color, size: 36, status: friend.effectiveStatus)
                } else {
                    Image(systemName: place.group ? "person.2" : "number")
                        .font(.icon(.callout, .medium))
                        .foregroundColor(palette.textSecondary)
                        .frame(width: 36, height: 36)
                        .background(palette.surfaceHighlight, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                }
                VStack(alignment: .leading, spacing: 1) {
                    HStack(spacing: 5) {
                        Text(place.name).font(.ui(.subheadline, .semibold)).foregroundColor(palette.textPrimary).lineLimit(1)
                        if place.encrypted { Image(systemName: "lock.shield.fill").font(.icon(.caption2)).foregroundColor(palette.success) }
                    }
                    Text(place.sub).font(.ui(.footnote)).foregroundColor(palette.textMuted).lineLimit(1)
                }
                Spacer(minLength: 8)
                Image(systemName: on ? "checkmark.circle.fill" : "circle")
                    .font(.icon(.title2))
                    .symbolRenderingMode(.palette)
                    .foregroundStyle(on ? .white : palette.border, palette.accent)
            }
            .frame(minHeight: 48)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(on ? [.isButton, .isSelected] : .isButton)
    }

    private var go: String {
        guard !chosen.isEmpty else { return app.l10n.send }
        return app.l10n.t("Envoyer à {0}", "Send to {0}").replacingOccurrences(of: "{0}", with: chosen.map(\.title).joined(separator: ", "))
    }

    private func preselect() {
        guard let raw = payload.suggestedTarget, !raw.isEmpty else { return }
        let id = raw.hasPrefix("dm:") ? String(raw.dropFirst(3)) : raw
        if let place = app.sendPlaces(files: !files.isEmpty).first(where: { if case .direct(id, _, _) = $0.destination { return true }; return false }) {
            chosen = [place.destination]
        }
    }

    // MARK: - Sending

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
            var failed: [ChatDestination] = []
            for place in targets {
                progress = app.l10n.t("Envoi…", "Sending…") + " " + place.title
                do {
                    try await send(to: place, as: sender)
                } catch {
                    failed.append(place)
                    problem = (error as? NotTaken)?.words ?? error.localizedDescription
                }
            }
            sending = false
            progress = nil
            chosen = failed
            if failed.count < targets.count {
                let reached = targets.filter { !failed.contains($0) }.map(\.title).joined(separator: ", ")
                app.showToast(app.l10n.t("Envoyé à {0}", "Sent to {0}").replacingOccurrences(of: "{0}", with: reached))
            }
            if failed.isEmpty { dismiss() }
        }
    }

    private struct NotTaken: Error { let words: String }

    private func send(to place: ChatDestination, as sender: String) async throws {
        let refused = NotTaken(words: app.l10n.t("{0} n'a pas reçu le message.", "{0} did not get the message.").replacingOccurrences(of: "{0}", with: place.title))
        var sent: [String] = []
        for file in files {
            do {
                let ready = try await app.sendable(file.url, name: file.name, mimeType: file.mimeType)
                sent.append(try await app.uploadAttachment(for: place, data: ready.data, filename: ready.name, mimeType: ready.mimeType).id)
            } catch {
                app.api.reportError(whereTag: "send_to", error: error, context: "upload_failed")
                throw error
            }
        }
        // Signed out meanwhile: what is left never goes out as the next account.
        guard app.myAccountID == sender else { throw refused }
        let key = ([place.id, "0", note] + files.map(\.id.uuidString)).joined(separator: "\n")
        guard await app.sendMessageConfirmed(to: place, text: note, files: sent, nonce: nonce(key)) else {
            throw refused
        }
    }
}
