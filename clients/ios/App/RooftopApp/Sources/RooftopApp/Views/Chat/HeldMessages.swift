import SwiftUI

/// The messages of this conversation that the server has not written yet, drawn as they will be, each with where it
/// stands (docs/sending.md).
struct HeldMessages: View {
    @ObservedObject var outbox: MessageOutbox
    @ObservedObject var courier: OutboxCourier
    let serverURL: String?
    let target: String
    let styleView: ChatStyleView
    let roomBg: String?
    var bubbles = false
    /// The last message above is ours too, a moment ago: the face is not drawn again.
    let follows: Bool
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette

    private var matchingItems: [HeldSend] {
        outbox.items.filter { $0.isMessage(serverURL: serverURL, target: target) }
    }

    private var authorDisplayName: String {
        let display = app.myDisplayName.trimmingCharacters(in: .whitespacesAndNewlines)
        if !display.isEmpty { return display }
        let accountName = app.account.name?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return accountName.isEmpty ? "Rooftop" : accountName
    }

    var body: some View {
        let items = matchingItems
        ForEach(items, id: \.nonce) { item in
            let hasReply = item.replyTo != nil || replyPreviewLine(for: item) != nil
            row(item, compact: !hasReply && (follows || item.nonce != items.first?.nonce))
        }
    }

    static func words(_ phase: SendPhase, of item: HeldSend, _ l10n: L10n) -> String {
        switch phase {
        case .sending: return l10n.sendingStatus
        case .keys: return l10n.waitingToSend
        case .offline: return l10n.t("En attente de connexion", "Waiting for connection")
        case .ours: return l10n.t("Souci de notre côté, ça partira tout seul", "Problem on our side, it will send by itself")
        case .notSent:
            if let reason = l10n.outboxErrorReason(item.errorCode) {
                return "\(l10n.notSentStatus) · \(reason)"
            }
            return l10n.notSentStatus
        case .refused:
            return item.media?.lazy.compactMap(\.refused).first.flatMap(UploadRefusal.init(rawValue:))?.text(l10n) ?? l10n.notSentStatus
        }
    }

    /// As in the message once written: nothing changes colour when it arrives.
    private var nameColor: Color {
        let hex = app.myProfileColor ?? app.myColor
        guard styleView != .sober, !hex.isEmpty else { return palette.textPrimary }
        let surfaces = RooftopMessageTextView.chatSurfaces(for: palette, roomBg: roomBg)
        return Color(hexString: RooftopChatStyleEngine.adaptTextColor(hex, isLight: palette.isLight, surfaces: surfaces)) ?? palette.textPrimary
    }

    private func row(_ item: HeldSend, compact: Bool) -> some View {
        let phase = courier.phase(of: item)
        let timestampDate = item.createdAt.map { Date(timeIntervalSince1970: TimeInterval($0) / 1000.0) }
        return HStack(alignment: .top, spacing: bubbles ? DmSide.gap : 10) {
            if bubbles {
                EmptyView()
            } else if compact {
                Spacer().frame(width: 36)
            } else {
                face(36)
            }
            VStack(alignment: bubbles ? .trailing : .leading, spacing: 4) {
                if bubbles, !compact, let timestampDate {
                    BubbleHead(name: authorDisplayName, time: Self.timeFormatter.string(from: timestampDate))
                }
                VStack(alignment: .leading, spacing: 4) {
                    if let replyLine = replyPreviewLine(for: item) {
                        HStack(spacing: 6) {
                            Image(systemName: "arrowshape.turn.up.left.fill")
                                .font(.icon(size: 10))
                                .foregroundColor(palette.textMuted)
                            Text(replyLine)
                                .font(.ui(.caption))
                                .foregroundColor(palette.textMuted)
                                .lineLimit(1)
                        }
                    }
                    if !compact && !bubbles {
                        HStack(spacing: 6) {
                            Text(authorDisplayName)
                                .font(.ui(.subheadline, .semibold))
                                .foregroundColor(nameColor)
                                .accessibilityHidden(true)
                            if let timestampDate {
                                Text(Self.timeFormatter.string(from: timestampDate))
                                    .font(.ui(.caption2))
                                    .foregroundColor(palette.textMuted)
                                    .accessibilityHidden(true)
                            }
                        }
                    }
                    if !item.text.isEmpty {
                        RooftopMessageTextView(raw: item.text, persona: app.buildOutgoingPersona(), styleView: styleView, roomBg: roomBg, fontScale: app.fontScale, isFrench: app.lang == .fr)
                            .opacity(phase == .sending ? 0.7 : 1)
                            .environment(\.rooftopPalette, bubbles ? palette.onBubble(.mine) : palette)
                    }
                    ForEach(item.media ?? []) { file in
                        fileView(file, of: item, phase: phase)
                    }
                    // Files already there when it was written (a share), of which only the names are known.
                    if item.media == nil, !item.files.isEmpty {
                        Label("\(item.files.count)", systemImage: "paperclip")
                            .font(.ui(.caption))
                            .foregroundColor(palette.textSecondary)
                    }
                    state(item, phase: phase)
                }
            }
            .dmBubble(bubbles ? .mine : nil, follows: compact, leaving: true)
            if !bubbles {
                Spacer(minLength: 0)
            } else if compact {
                Spacer().frame(width: DmSide.face)
            } else {
                face(DmSide.face)
            }
        }
        .padding(.top, bubbles ? DmSide.top(compact) : compact ? 1 : 8)
        .contentShape(Rectangle())
        .contextMenu {
            if phase != .sending {
                Button { app.sendAgain(item) } label: {
                    Label(app.l10n.retrySend, systemImage: "arrow.clockwise")
                }
            }
            Button(role: .destructive) { app.forgetHeld(item) } label: {
                Label(app.l10n.delete, systemImage: "trash")
            }
        }
    }

    private func face(_ size: CGFloat) -> some View {
        RooftopAvatarView(
            name: authorDisplayName,
            avatarID: app.myAvatar,
            serverBase: serverURL,
            isHome: serverURL == nil,
            colorHex: app.myProfileColor ?? app.myColor,
            size: size
        )
        .accessibilityHidden(true)
    }

    // MARK: - Where it stands

    @ViewBuilder
    private func state(_ item: HeldSend, phase: SendPhase) -> some View {
        // A refused file says why under itself.
        if phase == .notSent {
            HStack(spacing: 0) {
                Button { app.sendAgain(item) } label: {
                    HStack(spacing: 5) {
                        Image(systemName: "exclamationmark.circle.fill").font(.icon(size: 12)).foregroundColor(palette.dangerText)
                        (Text(Self.words(phase, of: item, app.l10n)).foregroundColor(palette.dangerText)
                            + Text(" · ").foregroundColor(palette.textMuted)
                            + Text(app.l10n.retrySend).foregroundColor(palette.textPrimary))
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .font(.ui(.caption, .semibold))
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityElement(children: .ignore)
                .accessibilityAddTraits(.isButton)
                .accessibilityLabel(spoken(item.text.isEmpty ? nil : item.text, phase: phase, of: item))
                .accessibilityHint(app.l10n.retrySend)
                Spacer(minLength: 12)
                Button { app.forgetHeld(item) } label: {
                    Image(systemName: "trash").font(.icon(size: 14)).foregroundColor(palette.textMuted)
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(app.l10n.removeUnsent)
            }
        } else if phase != .refused {
            HStack(spacing: 5) {
                Image(systemName: phase == .offline ? "wifi.slash" : phase == .sending ? "arrow.up.circle" : "clock").font(.icon(size: 11))
                Text(Self.words(phase, of: item, app.l10n) + percent(item, phase: phase))
            }
            .font(.ui(.caption))
            .foregroundColor(palette.textMuted)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(spoken(item.text.isEmpty ? nil : item.text, phase: phase, of: item))
        }
    }

    private func percent(_ item: HeldSend, phase: SendPhase) -> String {
        guard phase == .sending, let part = courier.progress(of: item), part > 0, part < 1 else { return "" }
        return " \(Int((part * 100).rounded())) %"
    }

    private func spoken(_ name: String?, phase: SendPhase, of item: HeldSend) -> String {
        [name, Self.words(phase, of: item, app.l10n)].compactMap { $0 }.joined(separator: ", ")
    }

    private func replyPreviewLine(for item: HeldSend) -> String? {
        let author = item.replyAuthor?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let preview = item.replyPreview?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if !author.isEmpty && !preview.isEmpty {
            return "\(author): \(preview)"
        }
        if !author.isEmpty {
            return "\(app.l10n.reply) \(author)"
        }
        if !preview.isEmpty {
            return preview
        }
        return nil
    }

    private static let timeFormatter: DateFormatter = {
        let df = DateFormatter()
        df.timeStyle = .short
        df.dateStyle = .none
        return df
    }()

    // MARK: - A file

    private func fileView(_ file: HeldFile, of item: HeldSend, phase: SendPhase) -> some View {
        let refusal = file.refused.flatMap(UploadRefusal.init(rawValue:))
        let mine: SendPhase = file.refused != nil ? .refused : phase == .refused ? .keys : phase
        let taps = file.refused != nil || phase == .notSent
        return Button {
            if file.refused != nil { courier.removeFile(file.id, from: item.nonce) } else if phase == .notSent { app.sendAgain(item) }
        } label: {
            VStack(alignment: .leading, spacing: 6) {
                if let picture = courier.thumbnail(of: file) {
                    Image(uiImage: picture).resizable().scaledToFill()
                        .frame(width: DmSide.media, height: Self.height(of: picture.size))
                        .opacity(phase == .sending ? 0.7 : 0.45)
                        .overlay { mark(file, phase: mine) }
                        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                } else {
                    card(file, phase: mine)
                }
                if file.refused != nil {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(refusal?.text(app.l10n) ?? app.l10n.notSentStatus)
                            .foregroundColor(palette.dangerText)
                            .fixedSize(horizontal: false, vertical: true)
                        Text(app.l10n.removeUnsent).fontWeight(.semibold).foregroundColor(palette.textPrimary)
                    }
                    .font(.ui(.caption))
                    .multilineTextAlignment(.leading)
                    .frame(maxWidth: DmSide.media, alignment: .leading)
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .allowsHitTesting(taps)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel([file.name, file.refused == nil ? Self.words(mine, of: item, app.l10n) : refusal?.text(app.l10n)].compactMap { $0 }.joined(separator: ", "))
        .accessibilityValue(phase == .sending ? "\(Int(((file.sent != nil ? 1 : courier.progress[file.id] ?? 0) * 100).rounded())) %" : "")
        .accessibilityHint(file.refused != nil ? app.l10n.removeUnsent : phase == .notSent ? app.l10n.retrySend : "")
        .accessibilityAddTraits(taps ? .isButton : [])
        .accessibilityRemoveTraits(taps ? [] : .isButton)
    }

    /// As the picture will be once sent, so that nothing jumps.
    @MainActor private static func height(of size: CGSize) -> CGFloat {
        guard size.width > 0 else { return 120 }
        return min(280, max(120, DmSide.media * size.height / size.width))
    }

    private func card(_ file: HeldFile, phase: SendPhase) -> some View {
        HStack(spacing: 10) {
            Image(systemName: file.mime.hasPrefix("video/") ? "film.fill" : file.mime.hasPrefix("audio/") ? "waveform" : "doc.fill")
                .foregroundColor(palette.accent)
            VStack(alignment: .leading, spacing: 2) {
                Text(file.name)
                    .font(.ui(.subheadline, .medium))
                    .foregroundColor(palette.textPrimary)
                    .lineLimit(1)
                    .truncationMode(.middle)
                Text(ByteCountFormatter.string(fromByteCount: Int64(file.size), countStyle: .file))
                    .font(.ui(.caption2))
                    .foregroundColor(palette.textMuted)
            }
            Spacer(minLength: 0)
            mark(file, phase: phase).frame(width: 34, height: 34)
        }
        .padding(10)
        .frame(width: DmSide.media)
        .background(palette.surfaceElevated, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    }

    @ViewBuilder
    private func mark(_ file: HeldFile, phase: SendPhase) -> some View {
        switch phase {
        case .sending where file.sent == nil:
            let part = courier.progress[file.id] ?? 0
            ZStack {
                Circle().fill(.black.opacity(0.55))
                Circle().stroke(.white.opacity(0.3), lineWidth: 3).padding(6)
                Circle().trim(from: 0, to: max(0.04, part)).stroke(.white, style: StrokeStyle(lineWidth: 3, lineCap: .round))
                    .rotationEffect(.degrees(-90)).padding(6)
                    .animation(.linear(duration: 0.2), value: part)
            }
            .frame(width: 34, height: 34)
        case .notSent: badge("arrow.clockwise", .black.opacity(0.65))
        case .refused: badge("xmark", palette.danger)
        case .offline, .ours: badge("clock", .black.opacity(0.55))
        default: EmptyView()
        }
    }

    private func badge(_ symbol: String, _ ground: Color) -> some View {
        Image(systemName: symbol).font(.icon(size: 15, weight: .bold)).foregroundColor(.white)
            .frame(width: 34, height: 34)
            .background(ground, in: Circle())
    }
}
