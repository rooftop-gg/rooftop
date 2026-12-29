import SwiftUI
import UIKit

/// What the room of the call watches together: above who is there, always in sight. « Watch » opens the player, here.
struct WatchStageCard: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette
    @Environment(\.verticalSizeClass) private var tallness
    @ObservedObject var watching: WatchRoom
    /// Something else covers the page.
    let covered: Bool

    @State private var width: CGFloat = 0
    @State private var full = false
    @State private var list = false

    /// A phone lying down has no room for both the player and the call.
    private var lying: Bool { tallness == .compact }

    var body: some View {
        // What it opens stays attached to a page that is always there.
        VStack(spacing: 0) {
            if let watch = watching.watch { card(watch) }
        }
        .sheet(isPresented: $list) { WatchListSheet(watching: watching) }
        .fullScreenCover(isPresented: $full) { WatchFullscreen(watching: watching) }
        .onChange(of: watching.joined) { on in if !on { full = false } }
    }

    private func card(_ watch: WatchState) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            if watching.joined { place(watch) }
            head(watch)
            buttons(watch)
            if let next = watch.queue.first, watching.joined { upNext(next, watch.queue.count) }
            if let notice = watching.notice, !list { WatchNotice(text: notice) }
        }
        .padding(12)
        .background(palette.surface, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).stroke(palette.border, lineWidth: 1))
        .background(GeometryReader { box in
            Color.clear.onAppear { width = box.size.width }.onChange(of: box.size.width) { width = $0 }
        })
        .padding(.horizontal, 8)
        .padding(.top, 8)
    }

    // MARK: - The player

    private func height(_ watch: WatchState) -> CGFloat {
        let wide = width * 9 / 16
        let least: CGFloat = watch.video.provider == .twitch ? 300 : 200
        // Too narrow for Twitch: what is said instead needs less.
        if watching.cutsCall || watch.video.provider == .twitch && width < 400 { return 170 }
        return max(least, min(wide, UIScreen.main.bounds.height * 0.45))
    }

    @ViewBuilder
    private func place(_ watch: WatchState) -> some View {
        Group {
            if watching.cutsCall {
                WatchInstead(watching: watching, watch: watch, open: nil).frame(height: height(watch))
            } else if lying {
                WatchInstead(watching: watching, watch: watch) { full = true }.frame(height: 120)
            } else {
                ZStack {
                    WatchPlace(watching: watching, inUse: !full && !covered)
                    if watching.tooSmall && !full { WatchInstead(watching: watching, watch: watch) { full = true } }
                    WatchPlayerSays(watching: watching, watch: watch)
                }
                .frame(height: height(watch))
            }
        }
        .frame(maxWidth: .infinity)
        .background(Color.black)
        // To the edges of the card: the players ask for all the width they can have.
        .padding(.horizontal, -12)
        .padding(.top, -12)
    }

    // MARK: - What plays, and the buttons

    private func head(_ watch: WatchState) -> some View {
        HStack(spacing: 10) {
            Image(systemName: "film")
                .font(.icon(.callout, .semibold))
                .foregroundColor(palette.accentText)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(watch.title)
                    .font(.ui(.subheadline, .semibold))
                    .foregroundColor(palette.textPrimary)
                    .lineLimit(2)
                TimelineView(.periodic(from: .now, by: 1)) { at in
                    Text(line(watch, at.date))
                        .font(.ui(.caption).monospacedDigit())
                        .foregroundColor(palette.textMuted)
                        .lineLimit(1)
                }
            }
            Spacer(minLength: 4)
            if !watching.joined {
                CardButton(app.l10n.t("Regarder", "Watch"), "play.fill", .main) { watching.join() }.fixedSize()
            }
        }
    }

    private func line(_ watch: WatchState, _ at: Date) -> String {
        let l = app.l10n
        let by = "\(l.t("par", "by")) \(watch.by)"
        if !watching.joined { return "\(l.t("Watch Together en cours", "Watch Together live")) · \(by)" }
        if watch.live { return "\(l.t("En direct", "Live")) · \(by)" }
        if watch.video.kind == .clip { return "Clip · \(by)" }
        return "\(WatchState.clock(watch.positionMs(at: at.timeIntervalSince1970 * 1000))) · \(by)"
    }

    private func buttons(_ watch: WatchState) -> some View {
        let l = app.l10n
        return ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                if watching.joined {
                    if watching.canControl {
                        if !watching.cutsCall, watch.video.provider == .youtube || watch.video.kind == .vod {
                            let plays = watch.playing && !watching.stopped
                            WatchButton(plays ? "pause.fill" : "play.fill", plays ? l.t("Mettre la vidéo en pause", "Pause the video") : l.t("Lancer la vidéo", "Play the video")) { watching.toggle() }
                        }
                        if !watch.queue.isEmpty {
                            WatchButton("forward.end.fill", l.t("Passer à la vidéo suivante de la file", "Skip to the next video in the queue"), text: "\(l.t("Passer", "Skip")) (\(watch.queue.count))") { watching.skip() }
                        }
                    }
                    if !watching.cutsCall { ownButtons(watch) }
                }
                if watching.canManage || !watch.queue.isEmpty {
                    WatchButton("list.bullet", l.t("Changer de vidéo ou gérer la file", "Change video or manage queue"),
                                text: watch.queue.isEmpty ? l.t("Changer", "Switch") : "\(l.t("File", "Queue")) (\(watch.queue.count))") {
                        watching.notice = nil
                        list = true
                    }
                }
                if watching.leads {
                    WatchButton(watch.hostOnly ? "lock.fill" : "lock.open.fill",
                                watch.hostOnly ? l.t("Hôte seul (toucher pour ouvrir à tous)", "Host only (tap to allow everyone)") : l.t("Ouvert à tous (toucher pour réserver à l'hôte)", "Open to all (tap to lock to host)"),
                                on: watch.hostOnly) { watching.lock(!watch.hostOnly) }
                } else if watch.hostOnly {
                    Label(l.t("Hôte seul", "Host only"), systemImage: "lock.fill")
                        .font(.ui(.caption, .semibold))
                        .foregroundColor(palette.textMuted)
                }
                if watching.joined {
                    WatchButton("eye.slash", l.t("Masquer le lecteur pour moi", "Hide player for me")) { watching.hide() }
                }
                if watching.canManage {
                    WatchButton("stop.fill", l.t("Arrêter Watch Together pour tout le salon", "Stop Watch Together for everyone in the room"), red: true) { watching.stopForAll() }
                }
            }
        }
    }

    @ViewBuilder
    private func ownButtons(_ watch: WatchState) -> some View {
        let l = app.l10n
        WatchButton(watching.muted ? "speaker.slash.fill" : "speaker.wave.2.fill",
                    watching.deafened ? l.t("Casque coupé", "Deafened") : watching.muted ? l.t("Réactiver le son de la vidéo", "Unmute the video") : l.t("Couper le son de la vidéo", "Mute the video"),
                    on: watching.muted) { watching.toggleSound() }
            .disabled(watching.deafened)
        WatchButton("arrow.up.left.and.arrow.down.right", l.t("Plein écran", "Fullscreen")) { full = true }
        if watch.video.provider == .twitch {
            if watch.video.kind != .clip {
                WatchButton("arrow.clockwise", watch.video.kind == .vod ? l.t("Resynchroniser la VOD", "Re-sync VOD") : l.t("Revenir au direct", "Re-sync to live")) { watching.again() }
            }
            if watching.mayChat {
                WatchButton("bubble.left.fill", l.t("Afficher ou masquer le chat Twitch", "Toggle Twitch chat"), on: watching.chatOpen) { watching.toggleChat() }
            }
            WatchButton("arrow.up.right.square", l.t("Ouvrir sur Twitch", "Open on Twitch")) { UIApplication.shared.open(watch.video.page()) }
        }
    }

    private func upNext(_ next: WatchQueueItem, _ count: Int) -> some View {
        Button { list = true } label: {
            HStack(spacing: 6) {
                Text("\(app.l10n.t("À suivre", "Up next")) (\(count))").foregroundColor(palette.accentText)
                Text(next.title).foregroundColor(palette.textSecondary).lineLimit(1)
                Spacer(minLength: 0)
                Image(systemName: "chevron.right").font(.icon(.caption2, .semibold)).foregroundColor(palette.textMuted)
            }
            .font(.ui(.caption, .semibold))
            .frame(minHeight: 32)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityHint(app.l10n.t("Voir la file", "View queue"))
    }
}

/// Where the player goes when this place is the one in use.
private struct WatchPlace: UIViewRepresentable {
    let watching: WatchRoom
    let inUse: Bool

    func makeUIView(context: Context) -> WatchPlayerBox {
        let box = WatchPlayerBox()
        box.watching = watching
        box.inUse = inUse
        return box
    }

    func updateUIView(_ box: WatchPlayerBox, context: Context) { box.inUse = inUse }

    static func dismantleUIView(_ box: WatchPlayerBox, coordinator: ()) { box.inUse = false }
}

/// In place of a player that has not the room its provider asks for.
private struct WatchInstead: View {
    @EnvironmentObject private var app: AppModel
    let watching: WatchRoom
    let watch: WatchState
    /// Nil when it cannot open here at all.
    let open: (() -> Void)?

    var body: some View {
        VStack(spacing: 10) {
            Text(open == nil
                ? app.l10n.t("Sur cette version d'iOS, la vidéo couperait l'appel. Mets iOS à jour pour la regarder ici.", "On this version of iOS, the video would cut off the call. Update iOS to watch it here.")
                : app.l10n.t("Le lecteur a besoin de plus de place.", "The player needs more room."))
                .font(.ui(.subheadline))
                .foregroundColor(.white)
                .multilineTextAlignment(.center)
            HStack(spacing: 8) {
                if let open { CardButton(app.l10n.t("Plein écran", "Fullscreen"), "arrow.up.left.and.arrow.down.right", .main, action: open) }
                if watch.video.provider == .twitch {
                    CardButton(app.l10n.t("Ouvrir sur Twitch", "Open on Twitch"), "arrow.up.right.square") { UIApplication.shared.open(watch.video.page()) }
                } else if open == nil {
                    CardButton(app.l10n.t("Ouvrir sur YouTube", "Open on YouTube"), "arrow.up.right.square") { UIApplication.shared.open(watch.pageNow) }
                }
            }
        }
        .padding(12)
    }
}

private extension WatchState {
    /// Its page at its provider, where the room is.
    var pageNow: URL { video.page(atSec: live ? 0 : Int(positionMs(at: Date().timeIntervalSince1970 * 1000) / 1000)) }
}

/// Over a player that cannot go on, or a clip whose sound is off.
private struct WatchPlayerSays: View {
    @EnvironmentObject private var app: AppModel
    @ObservedObject var watching: WatchRoom
    let watch: WatchState

    var body: some View {
        let l = app.l10n
        if let trouble = watching.trouble {
            VStack(spacing: 8) {
                Text(trouble.blocked ? l.t("Lecture intégrée désactivée sur cette vidéo", "Embedded playback disabled for this video") : l.t("Lecture YouTube interrompue", "YouTube playback interrupted"))
                    .font(.ui(.subheadline, .semibold))
                Text(trouble.blocked
                    ? l.t("L'auteur de cette vidéo n'autorise pas sa lecture en dehors de YouTube.", "The uploader disabled playback outside YouTube for this video.")
                    : l.t("YouTube a interrompu le flux ({0}). Tu peux réessayer ou ouvrir la vidéo sur YouTube.", "YouTube interrupted the stream ({0}). You can retry or open the video on YouTube.")
                        .replacingOccurrences(of: "{0}", with: trouble.detail.isEmpty ? "\(trouble.code)" : trouble.detail))
                    .font(.ui(.footnote))
                HStack(spacing: 8) {
                    CardButton(l.t("Réessayer", "Retry"), "arrow.clockwise", .main) { watching.again() }
                    CardButton(l.t("Ouvrir sur YouTube", "Open on YouTube"), "arrow.up.right.square") {
                        UIApplication.shared.open(watch.pageNow)
                    }
                }
            }
            .foregroundColor(.white)
            .multilineTextAlignment(.center)
            .padding(12)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Color.black)
        } else if watching.silentClip {
            Text(watching.deafened ? l.t("Son coupé (casque en sourdine).", "Audio muted (deafened).") : l.t("Son du clip coupé.", "Clip audio muted."))
                .font(.ui(.subheadline))
                .foregroundColor(.white)
        }
    }
}

/// The player alone, the phone lying down. Its own controls stay free: ours are above it, never over it.
private struct WatchFullscreen: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.dismiss) private var dismiss
    @ObservedObject var watching: WatchRoom

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 12) {
                Text(watching.watch?.title ?? "")
                    .font(.ui(.subheadline, .semibold))
                    .foregroundColor(.white)
                    .lineLimit(1)
                Spacer()
                if watching.mayChat {
                    icon("bubble.left.fill", app.l10n.t("Afficher ou masquer le chat Twitch", "Toggle Twitch chat")) { watching.toggleChat() }
                }
                icon("xmark", app.l10n.t("Quitter le plein écran", "Exit fullscreen")) { dismiss() }
            }
            .padding(.horizontal, 12)
            .frame(height: 44)
            ZStack {
                WatchPlace(watching: watching, inUse: true)
                if let watch = watching.watch {
                    if watching.tooSmall {
                        Text(app.l10n.t("Tourne ton téléphone pour voir la vidéo.", "Turn your phone to see the video."))
                            .font(.ui(.subheadline))
                            .foregroundColor(.white)
                    }
                    WatchPlayerSays(watching: watching, watch: watch)
                }
            }
        }
        .background(Color.black.ignoresSafeArea())
        .statusBarHidden()
        .onAppear { turn(true) }
        .onDisappear { turn(false) }
    }

    private func turn(_ lying: Bool) {
        if UIDevice.current.userInterfaceIdiom == .phone { PhoneTurn.ask(lying) }
    }

    private func icon(_ symbol: String, _ label: String, _ action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.icon(size: 16, weight: .bold))
                .foregroundColor(.white)
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
    }
}

private struct WatchButton: View {
    @Environment(\.rooftopPalette) private var palette
    private let symbol: String
    private let label: String
    private let text: String?
    private let on: Bool
    private let red: Bool
    private let action: () -> Void

    init(_ symbol: String, _ label: String, text: String? = nil, on: Bool = false, red: Bool = false, action: @escaping () -> Void) {
        (self.symbol, self.label, self.text, self.on, self.red, self.action) = (symbol, label, text, on, red, action)
    }

    var body: some View {
        Button(action: action) {
            HStack(spacing: 6) {
                Image(systemName: symbol).font(.icon(.footnote, .semibold))
                if let text { Text(text).font(.ui(.footnote, .semibold)).lineLimit(1) }
            }
            .foregroundColor(red ? palette.dangerText : on ? palette.accentText : palette.textPrimary)
            .padding(.horizontal, 12)
            .frame(minWidth: 44, minHeight: 40)
            .background(on ? palette.accentSoft : palette.surfaceElevated, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
    }
}

private struct WatchNotice: View {
    @Environment(\.rooftopPalette) private var palette
    let text: String

    var body: some View {
        Text(text)
            .font(.ui(.footnote))
            .foregroundColor(palette.textSecondary)
            .fixedSize(horizontal: false, vertical: true)
    }
}

/// Launching a video when nothing plays; the queue, and changing the video, when something does.
struct WatchListSheet: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette
    @Environment(\.dismiss) private var dismiss
    @ObservedObject var watching: WatchRoom

    @State private var link = ""
    @FocusState private var writing: Bool

    private var empty: Bool { link.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    var body: some View {
        let l = app.l10n
        SheetPage(title: "Watch Together") {
            VStack(alignment: .leading, spacing: 14) {
                if watching.watch == nil {
                    say(l.t("Regarde un live Twitch ou une vidéo YouTube ensemble avec le lecteur officiel, synchronisé pour tout le salon.", "Watch a Twitch live stream or YouTube video together with the official player, synced for the whole room."))
                }
                if let watch = watching.watch, !watching.joined {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(watch.title).font(.ui(.headline, .semibold)).foregroundColor(palette.textPrimary).lineLimit(2)
                        Text("\(l.t("Watch Together en cours", "Watch Together live")) · \(l.t("par", "by")) \(watch.by)").font(.ui(.footnote)).foregroundColor(palette.textMuted)
                    }
                    CardButton(l.t("Regarder", "Watch"), "play.fill", .main) {
                        watching.join()
                        dismiss()
                    }
                }
                if watching.watch == nil || watching.canManage {
                    form
                } else if !watching.canControl {
                    say(hostOnly)
                }
                if let notice = watching.notice { WatchNotice(text: notice) }
                if let queue = watching.watch?.queue, !queue.isEmpty {
                    Text("\(l.t("File d'attente", "Up next")) (\(queue.count))")
                        .font(.ui(.footnote, .semibold))
                        .foregroundColor(palette.textMuted)
                        .accessibilityAddTraits(.isHeader)
                    LazyVStack(spacing: 10) { ForEach(queue) { row($0) } }
                }
            }
        }
    }

    private var hostOnly: String {
        let l = app.l10n
        guard let owner = watching.room?.owner, let name = app.member(for: owner)?.name else {
            return l.t("Seul l'hôte du salon ou un modo peut contrôler la lecture.", "Only the room host or a moderator can control playback.")
        }
        return l.t("Seul {0} (hôte du salon) peut changer ou mettre en pause. Demande-lui de cliquer sur le cadenas pour ouvrir à tous.", "Only {0} (room host) can change or pause. Ask them to unlock it.").replacingOccurrences(of: "{0}", with: name)
    }

    private func say(_ text: String) -> some View {
        Text(text).font(.ui(.subheadline)).foregroundColor(palette.textSecondary).fixedSize(horizontal: false, vertical: true)
    }

    private var form: some View {
        let l = app.l10n
        return VStack(spacing: 10) {
            SheetField(label: l.t("Lien YouTube ou Twitch (live, VOD, clip)…", "YouTube or Twitch link (live, VOD, clip)…"), text: $link, max: 512, focused: writing)
                .focused($writing)
                .keyboardType(.URL)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .submitLabel(.go)
                .onSubmit { submit(queued: false) }
            HStack(spacing: 10) {
                CardButton(watching.watch == nil ? l.t("Lancer", "Start") : l.t("Lire maintenant", "Play now"), "play.fill", .main) { submit(queued: false) }
                if watching.watch != nil {
                    CardButton(l.t("+ File", "+ Queue"), nil) { submit(queued: true) }
                }
            }
            .disabled(empty)
            .opacity(empty ? 0.5 : 1)
        }
    }

    private func submit(queued: Bool) {
        guard !empty, watching.submit(link, queued: queued) else { return }
        link = ""
        dismiss()
    }

    private func row(_ item: WatchQueueItem) -> some View {
        HStack(spacing: 10) {
            CachedAsyncImage(url: item.video.picture, maxPixelSize: 240) { $0.resizable().scaledToFill() } placeholder: { palette.surfaceElevated }
                .frame(width: 80, height: 45)
                .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(item.title).font(.ui(.subheadline, .semibold)).foregroundColor(palette.textPrimary).lineLimit(2)
                Text("\(app.l10n.t("ajouté par", "added by")) \(item.addedBy)").font(.ui(.caption)).foregroundColor(palette.textMuted).lineLimit(1)
            }
            Spacer(minLength: 0)
            if watching.canManage {
                Button { watching.remove(item) } label: {
                    Image(systemName: "trash")
                        .font(.icon(.callout))
                        .foregroundColor(palette.dangerText)
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("\(app.l10n.t("Retirer", "Remove")) · \(item.title)")
            }
        }
    }
}
