import PhotosUI
import SwiftUI
import UIKit

/// Everything about a room that is set on a phone, on one page: the same parts, in the same order, as Android's
/// (`RoomSettingsScreen.kt`). Each shows with its right alone; what rings and the link are everyone's.
struct RoomSettingsView: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette
    @Environment(\.dismiss) private var dismiss

    let roomID: String
    /// The conversation it was opened from goes with the room.
    var onDeleted: () -> Void = {}

    @State private var picture: PhotosPickerItem?
    @State private var preview: Data?
    @State private var opened: String?
    @State private var writing: Writing?
    @State private var busy = false
    /// Moves when a cut ends, so that the page says so.
    @State private var now = Date()

    private var room: Channel? { app.channels.first { $0.id == roomID } }
    private var gone: Bool { room == nil || (opened != nil && opened != app.activeServerURL) }

    var body: some View {
        List {
            if let room {
                let rights = RoomRights(room: room, info: app.serverInfo)
                if rights.rename || rights.topic { general(room, rights) }
                if rights.topic && !room.isAway(app.serverInfo) && !gone {
                    banner(room)
                }
                notifications
                if rights.link { link(room) }
                if rights.access {
                    access(room, rights)
                    RoomAccessSections(room: room, busy: busy) { ask($0) }
                }
                if rights.bans { banned(room) }
                if rights.elsewhere {
                    Section {
                    } footer: {
                        Text(app.l10n.t("Voix, signalements et webhooks se règlent sur le web ou l'ordinateur.", "Voice, reports and webhooks are set on the web or a computer."))
                    }
                }
                if rights.delete { danger(room) }
            }
        }
        .listStyle(.insetGrouped)
        .scrollContentBackground(.hidden)
        .screenGround()
        .navigationTitle(app.l10n.t("Réglages du salon", "Room settings"))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                if busy { ProgressView().tint(palette.accent) }
            }
        }
        .safeAreaInset(edge: .bottom) {
            if app.voice.session != nil { Color.clear.frame(height: 64) }
        }
        .sheet(item: $writing) { WritingSheet(writing: $0) }
        .onAppear { if opened == nil { opened = app.activeServerURL } }
        .onChange(of: gone) { if $0 { dismiss() } }
        .task(id: cut) {
            guard let cut else { return }
            try? await Task.sleep(nanoseconds: UInt64(max(0, cut.timeIntervalSinceNow) * 1_000_000_000) + 50_000_000)
            if !Task.isCancelled { now = Date() }
        }
    }

    private func ask(_ change: ServerChange, then done: @escaping () -> Void = {}) {
        busy = true
        Task {
            if let why = await app.changeServer(change) { app.showToast(why) } else { done() }
            busy = false
        }
    }

    // MARK: - Parts

    private func banner(_ room: Channel) -> some View {
        Section(app.l10n.roomBannerTitle) {
            PhotosPicker(selection: $picture, matching: .images) {
                Label(app.l10n.t("Changer", "Change"), systemImage: "photo")
            }
            .task(id: picture) {
                guard let picture else { return }
                preview = nil
                let data = try? await picture.loadTransferable(type: Data.self)
                let png = await Task.detached {
                    data.flatMap { ServerLogo.centered($0, width: 1600, height: 200) }
                }.value
                guard !Task.isCancelled, !gone else { return }
                self.picture = nil
                preview = png
                if png == nil { app.showToast(app.l10n.t("Impossible de lire cette image", "Could not read this image")) }
            }
            if let preview, let image = UIImage(data: preview) {
                VStack(spacing: 8) {
                    Text(app.l10n.bannerDesktop)
                    Image(uiImage: image).resizable().aspectRatio(8, contentMode: .fit)
                    Text(app.l10n.bannerMobile)
                    Image(uiImage: image).resizable().aspectRatio(8, contentMode: .fit).frame(maxWidth: 180)
                    Text("1600 × 200 · 8:1")
                }.font(.ui(.caption)).frame(maxWidth: .infinity)
                Button(app.l10n.cancel) { self.preview = nil }
                Button(app.l10n.save) {
                    guard !busy, let opened, opened == app.activeServerURL else { return }
                    busy = true
                    Task {
                        if let why = await app.changeRoomBanner(preview, roomID: roomID, base: opened) {
                            app.showToast(why)
                        } else { self.preview = nil }
                        busy = false
                    }
                }
            } else if room.banner != nil {
                Button(app.l10n.t("Retirer", "Remove"), role: .destructive) { ask(.roomBanner(id: roomID, nil)) }
            }
        }.disabled(busy)
    }

    private func general(_ room: Channel, _ rights: RoomRights) -> some View {
        Section(app.l10n.t("Salon", "Room")) {
            SettingsValue(label: app.l10n.t("Nom", "Name"), text: room.name, open: rights.rename ? {
                writing = Writing(title: app.l10n.t("Nom", "Name"), text: room.name, max: ServerText.nameMax) {
                    let name = ServerText.oneLine($0, ServerText.nameMax)
                    return name == room.name ? nil : .renameRoom(id: room.id, name: name)
                }
            } : nil)
            let topic = room.topic ?? ""
            SettingsValue(label: app.l10n.t("Sujet", "Topic"), text: topic.isEmpty ? app.l10n.t("Aucun", "None") : topic, open: rights.topic ? {
                writing = Writing(
                    title: app.l10n.t("Sujet", "Topic"), text: topic, hint: app.l10n.t("De quoi on parle ici ?", "What is going on here?"),
                    max: ServerText.topicMax, lines: 3, mayBeEmpty: true
                ) {
                    let next = ServerText.oneLine($0, ServerText.topicMax)
                    return next == topic ? nil : .topic(id: room.id, next)
                }
            } : nil)
        }
        .listRowBackground(palette.surface)
    }

    private var cut: Date? { app.roomPrefs[roomID]?.cutUntil(max(now, Date())) }

    private var notifications: some View {
        Section(app.l10n.t("Mes notifications", "My notifications")) {
            choice(app.l10n.t("Me prévenir", "Notify me"), "bell", modeSaid(app.roomNotify(roomID)), Binding(get: { app.roomNotify(roomID) }, set: { app.setRoomNotify(roomID, $0) })) {
                ForEach(RoomNotify.allCases, id: \.self) { Text(modeSaid($0)).tag($0) }
            }
            choice(app.l10n.t("Couper pendant", "Mute for"), "bell.slash", cut.map(cutSaid) ?? app.l10n.t("Non", "No"), Binding(get: { cut == nil ? Cut.no : .running }, set: { picked in
                switch picked {
                case .no: app.uncutRoom(roomID)
                case .take(let length): app.setRoomNotify(roomID, .muted, until: length.end())
                case .running: break
                }
            })) {
                if let cut { Text(cutSaid(cut)).tag(Cut.running) }
                Text(app.l10n.t("Non", "No")).tag(Cut.no)
                Text(app.l10n.t("15 min", "15 min")).tag(Cut.take(.quarter))
                Text(app.l10n.t("1 h", "1 hour")).tag(Cut.take(.hour))
                Text(app.l10n.t("8 h", "8 hours")).tag(Cut.take(.night))
                Text(app.l10n.t("Jusqu'à demain 8 h", "Until tomorrow 8 AM")).tag(Cut.take(.tomorrow))
            }
        }
        .listRowBackground(palette.surface)
    }

    private enum Cut: Hashable {
        case no, running, take(RoomCut)
    }

    private func modeSaid(_ mode: RoomNotify) -> String {
        switch mode {
        case .all: return app.l10n.t("Tous les messages", "All messages")
        case .mentions: return app.l10n.t("@mentions uniquement", "@mentions only")
        case .muted: return app.l10n.t("Muet", "Muted")
        }
    }

    private func whoSaid(_ who: RoomWho) -> String {
        switch who {
        case .all: return app.l10n.t("Tout le serveur", "The whole server")
        case .roles, .key: return app.l10n.t("Rôles choisis", "Chosen roles")
        }
    }

    private func whoAbout(_ who: RoomWho) -> String {
        switch who {
        case .all: return app.l10n.t("Ouvert à tout le serveur, sauf les rôles décochés dans Voir.", "Open to the whole server, except roles unchecked under See.")
        case .roles, .key: return app.l10n.t("Privé : seuls les rôles cochés dans Voir (et le staff) voient ce salon.", "Private: only roles checked under See (and staff) can see this channel.")
        }
    }

    /// The day too, when it is not today.
    private func cutSaid(_ end: Date) -> String {
        let said = DateFormatter()
        said.locale = Locale(identifier: app.l10n.lang.rawValue)
        said.setLocalizedDateFormatFromTemplate(Calendar.current.isDateInToday(end) ? "jmm" : "EEEjmm")
        return app.l10n.t("Muet jusqu'à", "Muted until") + " " + said.string(from: end)
    }

    private func link(_ room: Channel) -> some View {
        let url = room.link(app.shareableInviteURL(for: app.selectedSpaceSlug))
        return Section(app.l10n.t("Lien du salon", "Room link")) {
            HStack {
                Image(systemName: "link").foregroundColor(palette.accent)
                // Its room and its keys are in what is copied: on screen they would hide the server's name.
                Text(url.replacingOccurrences(of: "https://", with: "").prefix { $0 != "#" })
                    .foregroundColor(palette.textPrimary).lineLimit(1).truncationMode(.middle)
                Spacer(minLength: 12)
                SettingsAct(label: app.l10n.t("Copier", "Copy")) {
                    UIPasteboard.general.string = url
                    app.showToast(app.l10n.t("Lien copié", "Link copied"))
                }
            }
        }
        .listRowBackground(palette.surface)
    }

    private func access(_ room: Channel, _ rights: RoomRights) -> some View {
        Section {
            choice(app.l10n.t("Qui entre ici", "Who comes in"), "person.2", whoSaid(room.who), Binding(get: { room.who }, set: { if $0 != room.who { ask(.roomWho(id: room.id, $0)) } })) {
                ForEach(RoomWho.allCases.filter { $0 != .key }, id: \.self) { Text(whoSaid($0)).tag($0) }
            }
            .disabled(busy || !rights.changeWho)
        } header: {
            Text(app.l10n.t("Accès", "Access"))
        } footer: {
            Text(whoAbout(room.who))
        }
        .listRowBackground(palette.surface)
    }

    private func banned(_ room: Channel) -> some View {
        let list = (room.bans ?? []).compactMap { id in app.members.first { $0.id == id } }
        return Section(app.l10n.t("Bannis de ce salon", "Banned from this room")) {
            if list.isEmpty {
                Text(app.l10n.t("Aucun banni dans ce salon.", "Nobody is banned from this room.")).foregroundColor(palette.textMuted)
            }
            ForEach(list) { member in
                HStack {
                    Text(member.name).foregroundColor(palette.textPrimary).lineLimit(1)
                    Spacer(minLength: 12)
                    SettingsAct(label: app.l10n.t("Débannir", "Unban")) { ask(.unbanFromRoom(id: room.id, member: member.id)) }.disabled(busy)
                }
            }
        }
        .listRowBackground(palette.surface)
    }

    private func danger(_ room: Channel) -> some View {
        Section(app.l10n.t("Zone de danger", "Danger zone")) {
            SettingsDanger(
                label: app.l10n.t("Supprimer ce salon", "Delete this room"),
                ask: app.l10n.t("Supprimer ce salon ?", "Delete this room?"),
                about: app.l10n.t("Supprime définitivement ce salon et ses messages pour tout le monde. Cette action est irréversible.", "Permanently deletes this room and its messages for everyone. This action cannot be undone.")
            ) { ask(.deleteRoom(id: room.id), then: onDeleted) }
            .disabled(busy)
        }
        .listRowBackground(palette.surface)
    }

    // MARK: - Rows

    /// A menu of our own around the choices: a picker alone writes what is chosen in the system's font.
    private func choice<Value: Hashable, Options: View>(_ label: String, _ symbol: String, _ said: String, _ picked: Binding<Value>, @ViewBuilder _ options: () -> Options) -> some View {
        Menu {
            Picker(label, selection: picked) { options() }.pickerStyle(.inline).labelsHidden()
        } label: {
            HStack {
                Image(systemName: symbol).foregroundColor(palette.accent)
                Text(label).foregroundColor(palette.textPrimary)
                Spacer(minLength: 16)
                Text(said).foregroundColor(palette.textSecondary).lineLimit(1)
                Image(systemName: "chevron.up.chevron.down").font(.icon(size: 13, weight: .semibold)).foregroundColor(palette.textSecondary)
            }
        }
    }
}

/// Reusable quick notification picker placed at the top of a channel's overflow menu and long-press context menu.
struct RoomNotifyMenu: View {
    @EnvironmentObject var app: AppModel
    let roomID: String

    private var mode: RoomNotify { app.roomNotify(roomID) }
    private var cut: Date? { app.roomPrefs[roomID]?.cutUntil(Date()) }
    private var isMuted: Bool { cut != nil || mode == .muted }

    private func modeLabel(_ value: RoomNotify) -> String {
        switch value {
        case .all: return app.l10n.t("Tous les messages", "All messages")
        case .mentions: return app.l10n.t("@mentions uniquement", "@mentions only")
        case .muted: return app.l10n.t("Muet", "Muted")
        }
    }

    var body: some View {
        Menu {
            Button { app.setRoomNotify(roomID, .all) } label: {
                if !isMuted && mode == .all {
                    Label(modeLabel(.all), systemImage: "checkmark")
                } else {
                    Text(modeLabel(.all))
                }
            }
            Button { app.setRoomNotify(roomID, .mentions) } label: {
                if !isMuted && mode == .mentions {
                    Label(modeLabel(.mentions), systemImage: "checkmark")
                } else {
                    Text(modeLabel(.mentions))
                }
            }
            Divider()
            if isMuted {
                Button { app.uncutRoom(roomID) } label: {
                    Label(app.l10n.t("Réactiver les notifications", "Unmute notifications"), systemImage: "bell")
                }
            } else {
                Button { app.setRoomNotify(roomID, .muted, until: RoomCut.quarter.end()) } label: {
                    Label(app.l10n.t("Pendant 15 min", "For 15 min"), systemImage: "clock")
                }
                Button { app.setRoomNotify(roomID, .muted, until: RoomCut.hour.end()) } label: {
                    Label(app.l10n.t("Pendant 1 h", "For 1 hour"), systemImage: "clock")
                }
                Button { app.setRoomNotify(roomID, .muted, until: RoomCut.night.end()) } label: {
                    Label(app.l10n.t("Pendant 8 h", "For 8 hours"), systemImage: "clock")
                }
                Button { app.setRoomNotify(roomID, .muted, until: RoomCut.tomorrow.end()) } label: {
                    Label(app.l10n.t("Jusqu'à demain 8 h", "Until tomorrow 8 AM"), systemImage: "clock")
                }
                Button { app.setRoomNotify(roomID, .muted) } label: {
                    Label(modeLabel(.muted), systemImage: "bell.slash")
                }
            }
        } label: {
            Label(
                "\(app.l10n.t("Notifications", "Notifications")) : \(modeLabel(isMuted ? .muted : mode))",
                systemImage: isMuted ? "bell.slash" : "bell"
            )
        }
    }
}
