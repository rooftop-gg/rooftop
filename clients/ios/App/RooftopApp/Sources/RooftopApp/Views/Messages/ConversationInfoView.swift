import SwiftUI
import UIKit

/// A conversation opened on its information, from a list.
struct ConversationInfoTarget: Identifiable {
    let destination: ChatDestination
    var step: ConversationInfoView.Step = .none
    var id: String { destination.id }
}

/// About a conversation, with a friend or a group: who is in it, what was shared in it, its encryption. What cannot be
/// taken back is asked first, and shows once the server says it is done.
struct ConversationInfoView: View {
    enum Step: Equatable { case none, leave, kick(GroupMember), transfer(GroupMember), rename, add }

    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette
    @Environment(\.dismiss) private var dismiss
    let destination: ChatDestination
    /// The group is no longer one's own: the conversation closes with it.
    let onGone: () -> Void

    @State private var step: Step
    @State private var waiting: GroupChange?
    @State private var patience: Task<Void, Never>?
    @State private var refused: String?
    @State private var name = ""
    @State private var card: PersonCardTarget?
    @State private var showKeys = false
    @State private var viewing: ViewerAlbum?
    @State private var revealed: Set<String> = []
    @FocusState private var naming: Bool

    init(destination: ChatDestination, step: Step = .none, onGone: @escaping () -> Void = {}) {
        self.destination = destination
        self.onGone = onGone
        _step = State(initialValue: step)
    }

    private var id: String {
        switch destination {
        case .channel(_, let id, _), .direct(let id, _, _): return id
        }
    }
    private var isGroup: Bool {
        if case .direct(_, _, let group) = destination { return group }
        return false
    }
    private var group: GroupChat? { app.groups.first { $0.id == id } }
    private var friend: Person? { app.friends.first { $0.id == id } }

    var body: some View {
        SheetPage(title: isGroup ? app.l10n.t("Infos du groupe", "Group info") : app.l10n.t("Infos", "Conversation info")) {
            VStack(alignment: .leading, spacing: 16) {
                if let group {
                    head(group)
                    if step == .add { friendsToAdd(group) } else if step != .rename, group.people.count < GroupChat.most, !free(group).isEmpty {
                        CardButton(app.l10n.t("Ajouter un ami", "Add a friend"), "person.badge.plus") { go(.add) }
                    }
                    members(group)
                } else if let friend {
                    head(friend)
                    if friend.official != true { DmTogetherSection(friend: friend, leave: leave) }
                }
                shared
                encryption
                if let friend, friend.official != true, let mutuals = app.dmMutuals[friend.id] { MutualsSections(mutuals: mutuals, leave: leave) }
            }
        } foot: {
            if let group {
                Group {
                    if step == .leave {
                        ask(group, say("Quitter {0} ?", "Leave {0}?", group.displayTitle), yes: app.l10n.t("Quitter", "Leave"), symbol: nil, .leave)
                    } else {
                        QuietButton(app.l10n.t("Quitter le groupe", "Leave group"), "rectangle.portrait.and.arrow.right", red: true, wide: true) { go(.leave) }
                            .accessibilityIdentifier("group-leave")
                    }
                }
                .padding(.top, 8)
            }
        }
        .sheet(item: $card) { PersonCard(target: $0) }
        .sheet(isPresented: $showKeys) { E2eeSessionSheet(destination: destination) }
        .fullScreenCover(item: $viewing) { MediaViewer(album: $0, app: app, serverBase: nil, isHome: true) }
        .onChange(of: group) { now in told(now) }
        .onDisappear { patience?.cancel() }
    }

    /// The window goes first, then what one chose opens.
    private func leave(_ then: @escaping () -> Void) {
        dismiss()
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.3, execute: then)
    }

    // MARK: - The group's changes

    private func go(_ next: Step) {
        refused = nil
        step = next
        if next == .rename { name = group?.name ?? ""; naming = true }
    }

    private func change(_ asked: GroupChange) {
        guard waiting == nil else { return }
        refused = nil
        guard app.homeSocket.changeGroup(asked, of: id) else { return fail() }
        waiting = asked
        patience = Task {
            try? await Task.sleep(nanoseconds: PersonCard.patience)
            if !Task.isCancelled, waiting == asked { fail() }
        }
        // Already so: the server has nothing new to tell.
        told(group)
    }

    private func fail() {
        waiting = nil
        refused = app.l10n.t("Aucune réponse du serveur.", "Server did not confirm the change.")
    }

    private func told(_ now: GroupChat?) {
        if let waiting, waiting.made(in: now) {
            patience?.cancel()
            self.waiting = nil
            step = .none
        }
        if isGroup, now == nil {
            dismiss()
            onGone()
        }
    }

    private func ask(_ group: GroupChat, _ title: String, yes: String, symbol: String?, look: CardButton.Look = .danger, _ asked: GroupChange) -> some View {
        AskBox(title, nil, yes: yes, symbol: symbol, look: look, busy: waiting != nil, refused: refused, no: { go(.none) }) { change(asked) }
    }

    // MARK: - Who

    private func head(_ group: GroupChat) -> some View {
        VStack(spacing: 6) {
            if let icon = group.icon, !icon.isEmpty {
                RooftopAvatarView(name: group.displayTitle, avatarID: icon, isHome: true, size: 56)
            } else {
                HStack(spacing: -14) {
                    ForEach(group.people.filter { $0.id != app.myAccountID }.prefix(3)) { one in
                        RooftopAvatarView(name: one.name, avatarID: one.avatar, isHome: true, colorHex: app.person(for: one.id)?.color, size: 46)
                            .background(palette.surface, in: Circle())
                    }
                }
                .accessibilityHidden(true)
            }
            if step == .rename {
                SheetField(label: app.l10n.t("Nom du groupe", "Group name"), text: $name, max: GroupChat.nameMax, focused: naming)
                    .focused($naming)
                    .submitLabel(.done)
                    .onSubmit(rename)
                    .padding(.top, 6)
                HStack(spacing: 10) {
                    CardButton(app.l10n.cancel, nil) { go(.none) }
                    CardButton(app.l10n.save, nil, .main, busy: waiting != nil, action: rename)
                }
                failure
            } else {
                Button { go(.rename) } label: {
                    HStack(spacing: 8) {
                        Text(group.displayTitle).font(.ui(.headline, .semibold)).foregroundColor(palette.textPrimary).lineLimit(2)
                        Image(systemName: "pencil").font(.icon(.subheadline, .medium)).foregroundColor(palette.textSecondary)
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityHint(app.l10n.t("Renommer", "Rename"))
                .accessibilityIdentifier("group-rename")
                Text(app.l10n.t("{0} membres sur {1}", "{0} of {1} members").replacingOccurrences(of: "{0}", with: "\(group.people.count)").replacingOccurrences(of: "{1}", with: "\(GroupChat.most)"))
                    .font(.ui(.footnote))
                    .foregroundColor(palette.textMuted)
            }
        }
        .frame(maxWidth: .infinity)
    }

    private func rename() {
        let clean = ServerText.oneLine(name, GroupChat.nameMax)
        if clean == group?.name { return go(.none) }
        change(.rename(clean))
    }

    private func head(_ friend: Person) -> some View {
        Button { card = PersonCardTarget(friend) } label: {
            VStack(spacing: 6) {
                RooftopAvatarView(name: friend.name, avatarID: friend.avatar, isHome: true, colorHex: friend.color, size: 56, status: friend.effectiveStatus, isOfficial: friend.official == true)
                Text(friend.name).font(.ui(.headline, .semibold)).foregroundColor(palette.textPrimary)
                Text(app.l10n.word(of: friend.effectiveStatus)).font(.ui(.footnote)).foregroundColor(palette.textMuted)
            }
            .frame(maxWidth: .infinity)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    @ViewBuilder private var failure: some View {
        if let refused { Text(refused).font(.ui(.footnote)).foregroundColor(palette.dangerText) }
    }

    /// The friends who are not in it yet.
    private func free(_ group: GroupChat) -> [Person] {
        app.friends.filter { one in one.id != RooftopConfig.supportBotID && one.official != true && !group.people.contains { $0.id == one.id } }
            .sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
    }

    private func friendsToAdd(_ group: GroupChat) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                SheetHeading(app.l10n.t("Ajouter un ami", "Add a friend"))
                Spacer()
                SettingsAct(label: app.l10n.cancel) { go(.none) }
            }
            ForEach(free(group)) { one in
                Button { change(.add([one.id])) } label: {
                    HStack(spacing: 11) {
                        RooftopAvatarView(name: one.name, avatarID: one.avatar, isHome: true, colorHex: one.color, size: 36, status: one.effectiveStatus)
                        Text(one.name).font(.ui(.subheadline, .semibold)).foregroundColor(palette.textPrimary).lineLimit(1)
                        Spacer(minLength: 8)
                        if waiting == .add([one.id]) { ProgressView() } else {
                            Image(systemName: "plus").font(.icon(.callout, .semibold)).foregroundColor(palette.accentText)
                        }
                    }
                    .frame(minHeight: 48)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(waiting != nil)
            }
            failure
        }
        .padding(12)
        .background(palette.surfaceElevated, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    }

    private func members(_ group: GroupChat) -> some View {
        let leads = group.owner == app.myAccountID
        let people = group.people.filter { $0.id == group.owner } + group.people.filter { $0.id != group.owner }
        return VStack(alignment: .leading, spacing: 2) {
            SheetHeading(app.l10n.t("Membres", "Members")).padding(.bottom, 2)
            ForEach(people) { one in
                member(one, owner: one.id == group.owner, leads: leads)
                if step == .kick(one) {
                    ask(group, say("Retirer {0} du groupe ?", "Remove {0} from the group?", one.name), yes: app.l10n.t("Retirer", "Remove"), symbol: nil, .kick(one.id))
                }
                if step == .transfer(one) {
                    ask(group, say("Donner la gestion à {0} ?", "Make {0} the group owner?", one.name), yes: app.l10n.t("Donner", "Transfer"), symbol: nil, look: .main, .transfer(one.id))
                }
            }
        }
    }

    private func member(_ one: GroupMember, owner: Bool, leads: Bool) -> some View {
        let mine = one.id == app.myAccountID
        let known = app.friends.first { $0.id == one.id }
        let status = mine ? app.myStatus.rawValue : known?.effectiveStatus
        let sub = owner ? app.l10n.t("Chef du groupe", "Group owner") : status.map(app.l10n.word(of:))
        return HStack(spacing: 4) {
            Button { if let who = app.person(for: one.id), !mine { card = PersonCardTarget(who) } } label: {
                HStack(spacing: 11) {
                    RooftopAvatarView(name: one.name, avatarID: one.avatar, isHome: true, colorHex: known?.color, size: 36, status: status)
                    VStack(alignment: .leading, spacing: 1) {
                        Text(mine ? "\(one.name) (\(app.l10n.t("toi", "you")))" : one.name)
                            .font(.ui(.subheadline, .semibold)).foregroundColor(palette.textPrimary).lineLimit(1)
                        if let sub { Text(sub).font(.ui(.footnote)).foregroundColor(palette.textMuted).lineLimit(1) }
                    }
                    Spacer(minLength: 8)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if owner {
                Image(systemName: "crown").font(.icon(.callout, .medium)).foregroundColor(palette.warning).frame(width: 40).accessibilityHidden(true)
            } else if leads {
                sign("crown", palette.textSecondary, app.l10n.t("Donner la gestion", "Transfer ownership")) { go(.transfer(one)) }
                sign("person.badge.minus", palette.dangerText, app.l10n.t("Retirer du groupe", "Remove from group")) { go(.kick(one)) }
            }
        }
        .frame(minHeight: 48)
    }

    private func sign(_ symbol: String, _ color: Color, _ label: String, _ action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol).font(.icon(.callout, .medium)).foregroundColor(color).frame(width: 40, height: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(waiting != nil)
        .accessibilityLabel(label)
    }

    // MARK: - What was shared, and the encryption

    @ViewBuilder private var shared: some View {
        let items = SharedItems(app.readable(app.messages(for: destination), in: destination))
        VStack(alignment: .leading, spacing: 8) {
            SheetHeading(app.l10n.t("Médias, fichiers et liens", "Media, files and links"))
            if items.isEmpty {
                Text(app.l10n.t("Rien de partagé pour l'instant.", "Nothing shared yet.")).font(.ui(.subheadline)).foregroundColor(palette.textMuted)
            }
            if !items.images.isEmpty {
                LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 6), count: 4), spacing: 6) {
                    ForEach(items.images) { thumbnail($0) }
                }
            }
            ForEach(Array(items.files.enumerated()), id: \.offset) { _, file in
                line(file.isVideo ? "film" : file.isAudio ? "waveform" : "doc", file.name ?? app.l10n.t("Fichier", "File"), size(of: file)) { open(file) }
            }
            ForEach(items.links) { link in
                line("link", link.host, link.url.absoluteString) { UIApplication.shared.open(link.url) }
            }
        }
    }

    private func thumbnail(_ file: FileRef) -> some View {
        let hidden = file.spoiler == true && !revealed.contains(file.id)
        return Button { if hidden { revealed.insert(file.id) } else { open(file) } } label: {
            palette.surfaceElevated
                .aspectRatio(1, contentMode: .fit)
                .overlay {
                    if sealed(file) {
                        Image(systemName: "lock.fill").font(.icon(.callout)).foregroundColor(palette.success)
                    } else if let url = address(of: file) {
                        CachedAsyncImage(url: url, maxPixelSize: 320) { $0.resizable().scaledToFill() } placeholder: { ProgressView() }
                    }
                }
                .overlay { if hidden { SpoilerCover() } }
                .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(file.alt.flatMap { $0.isEmpty ? nil : $0 } ?? file.name ?? app.l10n.t("Image", "Image"))
    }

    private func line(_ symbol: String, _ title: String, _ sub: String?, _ action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 11) {
                Image(systemName: symbol).font(.icon(.callout, .medium)).foregroundColor(palette.textSecondary)
                    .frame(width: 36, height: 36)
                    .background(palette.surfaceHighlight, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                VStack(alignment: .leading, spacing: 1) {
                    Text(title).font(.ui(.subheadline, .semibold)).foregroundColor(palette.textPrimary).lineLimit(1)
                    if let sub { Text(sub).font(.ui(.footnote)).foregroundColor(palette.textMuted).lineLimit(1) }
                }
                Spacer(minLength: 0)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    private func size(of file: FileRef) -> String? {
        file.size.flatMap { $0 > 0 ? ByteCountFormatter.string(fromByteCount: $0, countStyle: .file) : nil }
    }

    private func sealed(_ file: FileRef) -> Bool { file.encrypted == true || app.e2eeAttachmentDescriptor(for: file.id) != nil }

    private func address(of file: FileRef) -> URL? {
        file.id.hasPrefix("https://") ? URL(string: file.id) : RooftopConfig.fileURL(fileID: file.id, serverBase: nil, isHome: true)
    }

    private func open(_ file: FileRef) {
        let poster = file.poster.flatMap { RooftopConfig.fileURL(fileID: $0, serverBase: nil, isHome: true) }
        viewing = ViewerAlbum(files: [ViewerFile(file, url: address(of: file), poster: poster, encrypted: sealed(file))], start: 0)
    }

    private var encryption: some View {
        let on = app.isDestinationEncrypted(destination)
        return Button { showKeys = true } label: {
            HStack(spacing: 11) {
                Image(systemName: on ? "lock.shield.fill" : "shield").font(.icon(.callout, .medium)).foregroundColor(on ? palette.success : palette.textSecondary).frame(width: 36)
                VStack(alignment: .leading, spacing: 1) {
                    Text(app.l10n.t("Chiffrement", "Encryption")).font(.ui(.subheadline, .semibold)).foregroundColor(palette.textPrimary)
                    Text(on ? app.l10n.t("Activé", "Enabled") : app.l10n.t("Désactivé", "Off")).font(.ui(.footnote)).foregroundColor(palette.textMuted)
                }
                Spacer(minLength: 8)
                Image(systemName: "chevron.right").font(.icon(.footnote, .semibold)).foregroundColor(palette.textMuted)
            }
            .frame(minHeight: 48)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    private func say(_ fr: String, _ en: String, _ who: String) -> String {
        app.l10n.t(fr, en).replacingOccurrences(of: "{0}", with: who)
    }
}
