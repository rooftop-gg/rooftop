import SwiftUI
import UIKit

/// Someone's card: who they are, how loud one hears them in a call, and what one does with them. A block is confirmed here,
/// and shows once the server says it is done. The same card opens from a message, a list of members and a call.
struct PersonCard: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette
    @Environment(\.dismiss) private var dismiss

    let target: PersonCardTarget

    @State private var step: PersonCardTarget.Step
    /// The block or unblock on its way, by its nonce.
    @State private var waiting: String?
    @State private var refused = false
    @State private var detail = ""
    @State private var rolesOpen = false
    @State private var photo: ViewerAlbum?
    @State private var height: CGFloat = 480
    @FocusState private var writing: Bool

    /// As the server counts it (`REPORT_DETAIL_MIN`, `REPORT_DETAIL_MAX`, shared/protocol/reports.ts).
    static let detailMin = 5, detailMax = 400
    /// How long a block may stay unanswered before the card says it is not done.
    static let patience: UInt64 = 8_000_000_000

    init(target: PersonCardTarget) {
        self.target = target
        _step = State(initialValue: target.step)
    }

    var body: some View {
        let who = app.facts(of: target)
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                head(who)
                content(who)
                    .padding(.horizontal, 18)
                    .padding(.top, 14)
                    .padding(.bottom, 18)
            }
            .background(GeometryReader { box in Color.clear.preference(key: CardHeight.self, value: box.size.height) })
        }
        .scrollDismissesKeyboard(.interactively)
        .background(palette.surface.ignoresSafeArea())
        .onPreferenceChange(CardHeight.self) { next in
            guard next > 0, abs(next - height) > 1 else { return }
            var tx = Transaction()
            tx.disablesAnimations = true
            withTransaction(tx) { height = next }
        }
        .presentationDetents([.height(min(height, UIScreen.main.bounds.height * 0.9))])
        .presentationDragIndicator(.visible)
        .fullScreenCover(item: $photo) { MediaViewer(album: $0, app: app, serverBase: who.base, isHome: who.base == nil) }
        .task(id: who.blockID) {
            if who.blocked == nil, let key = who.blockID, key.hasPrefix("name:") {
                app.homeSocket.askMutuals(with: key)
            }
        }
        .onChange(of: who.blocked?.id) { _ in
            // The server's word.
            waiting = nil
            refused = false
            step = .none
        }
        .onChange(of: app.blockRefused) { nonce in if let nonce, nonce == waiting { refuse() } }
    }

    // MARK: - Who they are

    private func head(_ who: PersonFacts) -> some View {
        let tones = RooftopChatStyleEngine.bannerGradient(who.color)
        return VStack(alignment: .leading, spacing: 0) {
            LinearGradient(
                colors: [Color(hexString: tones.mid) ?? palette.accent, Color(hexString: tones.bottom) ?? palette.bg],
                startPoint: .topLeading, endPoint: .bottomTrailing
            )
            .profileHeader(who.blocked == nil ? who.profileBanner : nil, fallbackHeight: 96)
            .accessibilityHidden(true)

            avatar(who)
                .padding(.leading, 18)
                .padding(.top, -38)

            VStack(alignment: .leading, spacing: 3) {
                Text(who.name)
                    .font(.ui(.title3, .bold))
                    .foregroundColor(palette.textPrimary)
                    .accessibilityAddTraits(.isHeader)
                if let handle = who.handle {
                    Text("@\(handle)").font(.ui(.subheadline)).foregroundColor(palette.textMuted)
                }
                state(who)
            }
            .padding(.horizontal, 18)
            .padding(.top, 8)
        }
    }

    @ViewBuilder private func avatar(_ who: PersonFacts) -> some View {
        if let album = Self.album(of: who) {
            Button { photo = album } label: { portrait(who) }
                .buttonStyle(.plain)
                .accessibilityLabel(app.l10n.t("Agrandir l'avatar", "Enlarge avatar"))
                .accessibilityIdentifier("person-avatar")
        } else {
            portrait(who).accessibilityHidden(true)
        }
    }

    private func portrait(_ who: PersonFacts) -> some View {
        RooftopAvatarView(name: who.name, avatarID: who.avatar, serverBase: who.base, isHome: who.base == nil, colorHex: who.color, size: 72, isOfficial: who.official)
            .padding(4)
            .background(palette.surface, in: Circle())
            .overlay(alignment: .bottomTrailing) {
                if who.blocked == nil {
                    Circle()
                        .fill(tint(of: who.status))
                        .frame(width: 14, height: 14)
                        .padding(3)
                        .background(palette.surface, in: Circle())
                        .accessibilityHidden(true)
                }
            }
    }

    @ViewBuilder private func state(_ who: PersonFacts) -> some View {
        if who.blocked != nil {
            Text(say("Tu as bloqué {0}", "You blocked {0}", who.name)).font(.ui(.subheadline)).foregroundColor(palette.dangerText)
        } else if let room = who.room {
            let place = who.voiceID != nil ? app.l10n.t("En vocal avec toi", "In voice with you") : app.l10n.liveNow
            Text("\(place) · \(room)").font(.ui(.subheadline, .semibold)).foregroundColor(palette.success)
        } else if who.voiceID != nil {
            Text(app.l10n.t("En vocal avec toi", "In voice with you")).font(.ui(.subheadline, .semibold)).foregroundColor(palette.success)
        } else {
            Text(app.l10n.word(of: who.status)).font(.ui(.subheadline)).foregroundColor(palette.textMuted)
        }
    }

    /// The picture alone, for the viewer. Nil: who has none, or Rooftop itself.
    static func album(of who: PersonFacts) -> ViewerAlbum? {
        guard let id = who.avatar, !id.isEmpty, !who.official else { return nil }
        let url = RooftopAssets.presetAvatarIndex(from: id).flatMap { RooftopAssets.avatarURL(slot: $0) }
            ?? RooftopConfig.fileURL(fileID: id, serverBase: who.base, isHome: who.base == nil)
        guard let url else { return nil }
        return ViewerAlbum(files: [ViewerFile(FileRef(id: id, type: "image/webp", name: "\(who.name).webp"), url: url)], start: 0)
    }

    // MARK: - What the card holds

    @ViewBuilder private func content(_ who: PersonFacts) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            if who.blocked != nil {
                note(app.l10n.t("Vous ne pouvez plus vous lire. Tu ne l'entends plus en vocal. Débloquer ne vous remet pas amis.", "You can no longer read each other. You no longer hear them in voice. Unblocking does not make you friends again."))
            } else {
                if !who.mood.isEmpty { note(who.mood) }
                badges(who)
            }
            switch step {
            case .none:
                if who.blocked == nil { about(who) }
                actions(who)
            case .block:
                let friends = who.isFriend ? " " + app.l10n.t("Vous ne serez plus amis.", "You will no longer be friends.") : ""
                ask(
                    say("Bloquer {0} ?", "Block {0}?", who.name),
                    app.l10n.t("Vous ne pourrez plus vous lire. Tu ne l'entendras plus en vocal.", "You will no longer be able to read each other. You will no longer hear them in voice.") + friends,
                    yes: app.l10n.block, symbol: "nosign"
                ) { if let id = who.blockID { block(id, true) } }
            case .remove:
                ask(say("Retirer {0} de tes amis ?", "Remove {0} from your friends?", who.name), nil, yes: app.l10n.t("Retirer des amis", "Remove friend"), symbol: "person.badge.minus") {
                    if case .friend(let id) = who.tie { app.homeSocket.removeFriend(id: id) }
                    step = .none
                }
            case .report:
                reasons
            case .tell(let why):
                tell(why)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func note(_ words: String) -> some View {
        Text(words)
            .font(.ui(.subheadline))
            .foregroundColor(palette.textSecondary)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
            .background(palette.surfaceElevated, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
    }

    @ViewBuilder private func badges(_ who: PersonFacts) -> some View {
        let team = who.team || who.official || who.bot
        if team || !who.badges.isEmpty {
            PersonTags {
                if team { MemberBadgesRow(rooftopTeam: who.team, official: who.official, bot: who.bot) }
                ForEach(who.badges, id: \.self) { id in
                    HStack(spacing: 6) {
                        if let image = RooftopAssets.badgeImage(for: id) {
                            Image(uiImage: image).interpolation(.none).resizable().scaledToFit().frame(width: 16, height: 16)
                        }
                        Text(LootBadge.name(id))
                    }
                    .modifier(TagLook(round: false))
                }
            }
        }
    }

    @ViewBuilder private func about(_ who: PersonFacts) -> some View {
        if !who.roles.isEmpty || !who.assignableRoles.isEmpty {
            section(app.l10n.t("Rôles", "Roles")) {
                PersonTags {
                    ForEach(who.roles) { role in
                        HStack(spacing: 6) {
                            Circle().fill(Color(hexString: role.color) ?? palette.textMuted).frame(width: 8, height: 8)
                            Text(name(of: role))
                        }
                        .modifier(TagLook(round: true))
                    }
                    if !who.assignableRoles.isEmpty {
                        Button { rolesOpen.toggle() } label: {
                            Image(systemName: "plus")
                                .font(.icon(.caption, .bold))
                                .foregroundColor(rolesOpen ? palette.textPrimary : palette.textSecondary)
                                .frame(width: 30, height: 30)
                                .background(
                                    rolesOpen ? palette.accent.opacity(0.18) : palette.surfaceElevated,
                                    in: Circle()
                                )
                                .overlay(
                                    Circle().stroke(rolesOpen ? palette.accent : palette.border, lineWidth: 1)
                                )
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(app.l10n.t("Gérer les rôles", "Manage roles"))
                        .accessibilityIdentifier("person-roles-add")
                    }
                }
                if rolesOpen, !who.assignableRoles.isEmpty, let mid = who.memberID {
                    let held = Set(who.roles.map(\.id))
                    VStack(spacing: 4) {
                        ForEach(who.assignableRoles) { role in
                            let has = held.contains(role.id)
                            Button { app.toggleMemberRole(memberID: mid, roleID: role.id) } label: {
                                HStack(spacing: 8) {
                                    Circle().fill(Color(hexString: role.color) ?? palette.textMuted).frame(width: 8, height: 8)
                                    Text(name(of: role))
                                        .font(.ui(.subheadline, has ? .semibold : .medium))
                                        .foregroundColor(has ? palette.textPrimary : palette.textSecondary)
                                        .lineLimit(1)
                                    Spacer()
                                    if has {
                                        Image(systemName: "checkmark")
                                            .font(.icon(.caption, .bold))
                                            .foregroundColor(palette.accent)
                                    }
                                }
                                .padding(.horizontal, 10)
                                .frame(minHeight: 34)
                                .background(
                                    has ? palette.surfaceElevated : Color.clear,
                                    in: RoundedRectangle(cornerRadius: 8, style: .continuous)
                                )
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                        }
                    }
                    .padding(6)
                    .background(palette.surface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(palette.border, lineWidth: 1))
                }
            }
        }
        if let id = who.voiceID { PersonVolume(id: id) }
    }

    private func section(_ title: String, @ViewBuilder _ inside: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: 7) {
            Text(title).font(.ui(.footnote, .semibold)).foregroundColor(palette.textMuted)
            inside()
        }
    }

    // MARK: - What one does with them

    @ViewBuilder private func actions(_ who: PersonFacts) -> some View {
        if let blocked = who.blocked {
            CardButton(app.l10n.unblock, "arrow.uturn.backward", busy: waiting != nil) { block(blocked.id, false) }
            if refused { failure }
        } else {
            switch who.tie {
            case .me:
                CardButton(app.l10n.t("Modifier le profil", "Edit profile"), "pencil", .main) { leave { app.selectedTab = .profile } }
            case .friend(let id):
                HStack(spacing: 10) {
                    CardButton(app.l10n.t("Écrire", "Write"), "bubble.left", .main) { write(to: id, who.name) }
                    if !who.official, who.voiceID == nil || app.voice.session?.targetID != id {
                        CardButton(app.l10n.t("Appeler", "Call"), "phone") { call(id, who.name) }
                    }
                }
            case .asks(let id):
                CardButton(app.l10n.t("Accepter", "Accept"), "checkmark", .main) { app.homeSocket.acceptFriend(id: id) }
            case .asked(let id):
                if let account = who.account, !who.official, !who.bot {
                    CardButton(app.l10n.t("Écrire", "Write"), "bubble.left") {
                        leave { app.homeSocket.startDm(name: account) }
                    }
                }
                CardButton(app.l10n.t("Annuler la demande", "Cancel the request"), "xmark") { app.homeSocket.removeFriend(id: id) }
            case .none:
                if let account = who.account, !who.official {
                    if !who.bot {
                        CardButton(app.l10n.t("Écrire", "Write"), "bubble.left") {
                            leave { app.homeSocket.startDm(name: account) }
                        }
                    }
                    CardButton(app.l10n.addFriend, "person.badge.plus", .main) { app.homeSocket.addFriend(name: account) }
                }
            }
        }
        if who.tie != .me, !who.official, !who.bot {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 0) { quiet(who, wide: true) }
                VStack(alignment: .leading, spacing: 0) { quiet(who, wide: false) }
            }
        }
    }

    @ViewBuilder private func quiet(_ who: PersonFacts, wide: Bool) -> some View {
        if who.isFriend, who.blocked == nil {
            QuietButton(app.l10n.t("Retirer des amis", "Remove friend"), "person.badge.minus", wide: wide) { go(.remove) }
        }
        QuietButton(app.l10n.report, "flag", wide: wide) { go(.report) }
        if who.canBlock, who.blocked == nil {
            QuietButton(app.l10n.block, "nosign", red: true, wide: wide) { go(.block) }
        }
    }

    private func ask(_ title: String, _ words: String?, yes: String, symbol: String, _ act: @escaping () -> Void) -> some View {
        AskBox(title, words, yes: yes, symbol: symbol, busy: waiting != nil, refused: refused ? failureWords : nil, no: { go(.none) }, act)
    }

    private var failureWords: String { app.l10n.t("Blocage impossible pour le moment. Réessaie.", "Could not block right now. Try again.") }

    private var failure: some View {
        Text(failureWords)
            .font(.ui(.footnote))
            .foregroundColor(palette.dangerText)
    }

    private var reasons: some View {
        VStack(spacing: 8) {
            ForEach(ReportReason.allCases) { why in
                CardButton(why.label(app.l10n), nil) { go(.tell(why)) }
            }
            QuietButton(app.l10n.cancel, "xmark", wide: true) { go(.none) }
        }
    }

    private func tell(_ why: ReportReason) -> some View {
        let words = detail.trimmingCharacters(in: .whitespacesAndNewlines)
        return VStack(alignment: .leading, spacing: 10) {
            Text(why.label(app.l10n)).font(.ui(.headline, .bold)).foregroundColor(palette.textPrimary)
            Text(app.l10n.t("Que s'est-il passé ?", "What happened?")).font(.ui(.footnote, .semibold)).foregroundColor(palette.textMuted)
            TextField(app.l10n.t("Explique brièvement (5 car. min)…", "Briefly explain why (5 chars min)…"), text: $detail, axis: .vertical)
                .font(.ui(.body))
                .foregroundColor(palette.textPrimary)
                .lineLimit(2...5)
                .focused($writing)
                .padding(12)
                .background(palette.bg, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                .onChange(of: detail) { if $0.count > Self.detailMax { detail = String($0.prefix(Self.detailMax)) } }
                .onAppear { writing = true }
            Text(app.l10n.t("Les faux signalements abusifs entraînent la suspension du compte.", "False or abusive reports lead to account suspension."))
                .font(.ui(.caption))
                .foregroundColor(palette.textMuted)
            HStack(spacing: 10) {
                CardButton(app.l10n.cancel, "xmark") { go(.none) }
                CardButton(app.l10n.t("Envoyer le signalement", "Send report"), nil, .danger) { report(why, words) }
                    .disabled(words.count < Self.detailMin)
                    .opacity(words.count < Self.detailMin ? 0.5 : 1)
            }
        }
    }

    // MARK: - What a tap does

    private func go(_ next: PersonCardTarget.Step) {
        writing = false
        refused = false
        waiting = nil
        withAnimation(.easeOut(duration: 0.18)) { step = next }
    }

    private func block(_ id: String, _ on: Bool) {
        guard waiting == nil else { return }
        refused = false
        guard let nonce = app.setBlocked(id, on) else { refused = true; return }
        waiting = nonce
        Task {
            try? await Task.sleep(nanoseconds: Self.patience)
            if waiting == nonce { refuse() }
        }
    }

    private func refuse() {
        waiting = nil
        refused = true
    }

    private func report(_ why: ReportReason, _ words: String) {
        if let member = target.member {
            app.placeSocket.sendReport(why: why.rawValue, memberID: member.id, detail: words)
        } else {
            app.homeSocket.report(with: target.id, why: why.rawValue, detail: words)
        }
        // The answer is said over the page behind.
        dismiss()
    }

    private func write(to id: String, _ name: String) {
        leave {
            let there = ChatDestination.direct(targetID: id, title: name, isGroup: false)
            app.selectedTab = .messages
            app.pendingChatNavigation = there
            app.openChat(there)
        }
    }

    private func call(_ id: String, _ name: String) {
        app.startDMCall(targetID: id, title: name)
        dismiss()
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { app.showVoiceStage = true }
    }

    /// Leaves the card, and the call's page under it, for another page.
    private func leave(_ then: @escaping () -> Void) {
        dismiss()
        app.showVoiceStage = false
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.3, execute: then)
    }

    // MARK: - Words and colours

    private func say(_ fr: String, _ en: String, _ name: String) -> String {
        app.l10n.t(fr, en).replacingOccurrences(of: "{0}", with: name)
    }

    private func name(of role: Role) -> String {
        guard role.isSystem == true else { return role.name }
        switch role.name {
        case "Propriétaire", "Owner": return app.l10n.t("Propriétaire", "Owner")
        case "Modérateur", "Moderator": return app.l10n.t("Modérateur", "Moderator")
        default: return role.name
        }
    }

    private func tint(of status: String) -> Color {
        switch status {
        case "online": return palette.success
        case "away": return palette.warning
        case "busy": return palette.danger
        default: return palette.textMuted
        }
    }
}

/// How loud one hears them, for oneself alone. Only drawn during a call together.
private struct PersonVolume: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette
    let id: String

    var body: some View {
        let mine = app.voice.hears(id)
        let whole = mine.volume == 1
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text(app.l10n.t("Volume pour toi", "Volume for you")).font(.ui(.footnote, .semibold)).foregroundColor(palette.textMuted)
                Spacer()
                Button { app.voice.hear(id, mine.withVoice(volume: 1)) } label: {
                    HStack(spacing: 6) {
                        if !whole { Image(systemName: "arrow.uturn.backward").font(.icon(.caption, .semibold)) }
                        Text("\(Int((mine.volume * 100).rounded())) %").font(.ui(.subheadline, .bold).monospacedDigit())
                    }
                    .foregroundColor(palette.textPrimary)
                    .frame(minHeight: 32)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .allowsHitTesting(!whole)
                .accessibilityHidden(whole)
                .accessibilityLabel(app.l10n.t("Revenir à 100 %", "Back to 100%"))
            }
            HStack(spacing: 12) {
                Image(systemName: mine.muted || mine.volume == 0 ? "speaker.slash" : "speaker.wave.2").font(.icon(.body)).foregroundColor(palette.textPrimary).frame(width: 26)
                Slider(
                    value: Binding(get: { mine.volume }, set: { app.voice.hear(id, mine.withVoice(volume: ($0 * 20).rounded() / 20)) }),
                    in: 0...2
                )
                .tint(palette.accent)
                // Where 100 % is.
                .background(Capsule().fill(palette.textMuted).frame(width: 2, height: 16))
                .accessibilityLabel(app.l10n.t("Volume pour toi", "Volume for you"))
                .accessibilityValue("\(Int((mine.volume * 100).rounded())) %")
                .accessibilityIdentifier("person-volume")
            }
            CardButton(
                mine.muted ? app.l10n.t("Remettre le son", "Turn the sound on") : app.l10n.t("Couper pour moi", "Mute for me"),
                mine.muted ? "speaker.wave.2" : "speaker.slash"
            ) { app.voice.hear(id, mine.withVoice(muted: !mine.muted)) }
        }
        .padding(14)
        .background(palette.surfaceElevated, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    }
}

private struct TagLook: ViewModifier {
    @Environment(\.rooftopPalette) private var palette
    let round: Bool

    func body(content: Content) -> some View {
        content
            .font(.ui(.footnote, .semibold))
            .foregroundColor(palette.textPrimary)
            .lineLimit(1)
            .padding(.horizontal, 10)
            .frame(minHeight: 30)
            .background(palette.surfaceElevated, in: RoundedRectangle(cornerRadius: round ? 15 : 8, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: round ? 15 : 8, style: .continuous).stroke(palette.border, lineWidth: 1))
    }
}

/// Side by side, and on the next line once there is no more room.
private struct PersonTags: Layout {
    var gap: CGFloat = 7

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width ?? .infinity
        let spots = places(in: width, subviews)
        return CGSize(width: width.isFinite ? width : spots.map(\.maxX).max() ?? 0, height: spots.map(\.maxY).max() ?? 0)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        for (one, spot) in zip(subviews, places(in: bounds.width, subviews)) {
            one.place(at: CGPoint(x: bounds.minX + spot.minX, y: bounds.minY + spot.minY), proposal: ProposedViewSize(spot.size))
        }
    }

    private func places(in width: CGFloat, _ subviews: Subviews) -> [CGRect] {
        var x: CGFloat = 0, y: CGFloat = 0, row: CGFloat = 0
        return subviews.map { one in
            let wish = one.sizeThatFits(.unspecified)
            let size = CGSize(width: min(wish.width, width), height: wish.height)
            if x > 0, x + size.width > width { (x, y, row) = (0, y + row + gap, 0) }
            defer { x += size.width + gap; row = max(row, size.height) }
            return CGRect(origin: CGPoint(x: x, y: y), size: size)
        }
    }
}
