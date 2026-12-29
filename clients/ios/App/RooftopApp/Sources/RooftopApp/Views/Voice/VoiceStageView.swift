import LiveKit
import SwiftUI
import UIKit

public struct VoiceStageView: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette
    @Environment(\.dismiss) private var dismiss

    @State private var showPrivacyCode = false
    @State private var showSettings = false
    @State private var fullscreenTileID: String?
    @State private var card: PersonCardTarget?
    @State private var showSoundbox = false
    @State private var showWatch = false
    @State private var allowVoiceInClips = true

    public init() {}

    private func activeRecorders(for session: ActiveVoiceSession) -> [String] {
        var names = Set(app.voice.recordingPeers)
        let myIDs = Set([app.myMemberID, app.myAccountID].filter { !$0.isEmpty })
        if session.isHome {
            for person in app.activeDMCalls[session.targetID] ?? [] {
                if !myIDs.contains(person.id), person.recording == true {
                    let friendName = app.friends.first(where: { $0.id == person.id })?.displayName
                    let groupName = app.groups.first(where: { $0.id == session.targetID })?.people.first(where: { $0.id == person.id })?.name
                    names.insert(friendName ?? groupName ?? app.l10n.t("Membre", "Member"))
                }
            }
        } else {
            for m in app.voiceMembers(in: session.targetID) {
                if !myIDs.contains(m.id), m.voice?.recording == true {
                    names.insert(app.memberName(for: m.id))
                }
            }
        }
        return names.sorted()
    }

    private var fullscreenTile: VoiceVideoTile? {
        guard let id = fullscreenTileID else { return nil }
        return app.voice.videoTiles.first(where: { $0.id == id })
    }

    private func pairedTextDestination(for session: ActiveVoiceSession) -> ChatDestination? {
        if session.isHome {
            let isGrp = session.targetID.hasPrefix("g:")
            return .direct(targetID: session.targetID, title: session.label, isGroup: isGrp)
        }
        if let ch = app.channels.first(where: { $0.id == session.targetID }),
           let textID = ch.textId, !textID.isEmpty {
            return .channel(serverURL: session.serverURL, channelID: textID, title: "#\(ch.name)")
        }
        return nil
    }

    private func open(_ tool: CallTool) {
        switch tool {
        case .watch:
            app.watching.notice = nil
            showWatch = true
        case .soundbox: showSoundbox = true
        case .wizz: app.sendVoiceWizz()
        case .flip:
            UIImpactFeedbackGenerator(style: .light).impactOccurred()
            Task { await app.voice.flipCamera() }
        case .chat: openChat()
        case .settings: showSettings = true
        }
    }

    private func openChat() {
        guard let session = app.voice.session, let chat = pairedTextDestination(for: session) else { return }
        dismiss()
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) {
            if case .direct = chat {
                app.selectedTab = .messages
            } else {
                app.selectedTab = .servers
            }
            app.pendingChatNavigation = chat
            app.openChat(chat)
        }
    }

    public var body: some View {
        NavigationStack {
            Group {
                if let session = app.voice.session {
                    VStack(spacing: 0) {
                        e2eeStatusPill(session)
                            .padding(.top, 8)
                            .padding(.horizontal, 16)

                        let recorders = activeRecorders(for: session)
                        if !recorders.isEmpty {
                            recordingAlertBanner(recorders: recorders)
                                .padding(.top, 6)
                                .padding(.horizontal, 16)
                        }

                        WatchStageCard(watching: app.watching, covered: fullscreenTileID != nil)

                        ScrollView {
                            VStack(spacing: 16) {
                                if !session.isHome, app.isLobby(session.targetID, on: session.serverURL) { LobbyGuide() }

                                // Native Metal Video / 1440p60 Screen Share Tiles with tap-to-fullscreen & persistent zoom!
                                if !app.voice.videoTiles.isEmpty {
                                    ForEach(app.voice.videoTiles) { tile in
                                        VStack(alignment: .leading, spacing: 6) {
                                            HStack {
                                                Label(
                                                    tile.isScreenShare ? "\(tile.displayName) · Screen" : tile.displayName,
                                                    systemImage: tile.isScreenShare ? "rectangle.inset.filled.and.person.filled" : "video.fill"
                                                )
                                                .font(.ui(.caption, .semibold))
                                                .foregroundColor(palette.textSecondary)
                                                Spacer()
                                                if tile.id == "local-cam" { CameraQualityMenu() }
                                                Button {
                                                    fullscreenTileID = tile.id
                                                } label: {
                                                    Label(app.l10n.t("Plein écran", "Fullscreen"), systemImage: "arrow.up.left.and.arrow.down.right")
                                                        .font(.ui(.caption2, .semibold))
                                                        .foregroundColor(palette.accent)
                                                        .padding(.horizontal, 8)
                                                        .padding(.vertical, 4)
                                                        .background(palette.accentSoft, in: Capsule())
                                                }
                                                .buttonStyle(.plain)
                                            }
                                            ZStack(alignment: .bottomTrailing) {
                                                VoiceTileVideo(
                                                    tile: tile,
                                                    layoutMode: tile.isScreenShare ? .fit : .fill,
                                                    loadingText: app.l10n.t("Chargement…", "Loading…")
                                                )
                                                .frame(height: tile.isScreenShare ? 240 : 200)
                                                .background(Color.black)
                                                .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
                                                .contentShape(Rectangle())
                                                .onTapGesture {
                                                    fullscreenTileID = tile.id
                                                }

                                                Image(systemName: "arrow.up.left.and.arrow.down.right")
                                                    .font(.icon(.caption, .bold))
                                                    .foregroundColor(.white)
                                                    .padding(7)
                                                    .background(.black.opacity(0.6), in: Circle())
                                                    .padding(10)
                                                    .allowsHitTesting(false)
                                            }
                                            if tile.isScreenShare && tile.hasScreenAudio {
                                                let streamHeard = app.voice.hears(tile.participantID)
                                                StreamAudioVolumeBar(
                                                    volume: streamHeard.screenVolume,
                                                    muted: streamHeard.screenMuted,
                                                    volumeLabel: app.l10n.t("Volume du stream", "Stream volume"),
                                                    muteLabel: app.l10n.t("Couper le son de cet écran", "Mute this screen's sound"),
                                                    unmuteLabel: app.l10n.t("Remettre le son de cet écran", "Unmute this screen's sound"),
                                                    resetLabel: app.l10n.t("Revenir à 100 %", "Back to 100%"),
                                                    overlayStyle: false,
                                                    onToggleMute: { app.voice.toggleScreenMute(tile.participantID) },
                                                    onVolumeChange: { app.voice.setScreenVolume(tile.participantID, volume: ($0 * 20).rounded() / 20) }
                                                )
                                            }
                                        }
                                    }
                                }

                                // Who is in the call: a tap opens their card, with their volume
                                participantGrid(session)

                                if app.voice.screenRefused {
                                    Text(app.l10n.shareNotStarted)
                                        .font(.ui(.caption))
                                        .foregroundColor(palette.dangerText)
                                        .padding(.horizontal)
                                }
                                if let err = app.voice.lastError {
                                    Text(err == VoiceEngine.notSealed ? app.l10n.t("Les clés de chiffrement n'ont pas pu être vérifiées.", "Encryption keys could not be verified.")
                                        : err == VoiceEngine.slow ? app.l10n.t("Connexion lente", "Slow connection") : err)
                                        .font(.ui(.caption))
                                        .foregroundColor(palette.dangerText)
                                        .padding(.horizontal)
                                }
                            }
                            .padding(16)
                        }

                        Divider().background(palette.border)
                        if app.voice.choices.holdToTalk { HoldToTalk(cut: session.muted) }
                        controlsDock(session)
                    }
                    .screenGround()
                    .navigationTitle(session.label)
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar {
                        ToolbarItem(placement: .cancellationAction) {
                            Button { dismiss() } label: {
                                Image(systemName: "chevron.down")
                                    .font(.icon(.headline))
                                    .frame(width: 44, height: 44)
                                    .contentShape(Rectangle())
                            }
                            .accessibilityLabel(app.l10n.t("Fermer", "Close"))
                        }
                        ToolbarItem(placement: .navigationBarTrailing) {
                            CallToolsButton(watching: app.watching, session: session, chat: pairedTextDestination(for: session) != nil, showWatch: $showWatch) { open($0) }
                        }
                    }
                    #if DEBUG
                    .onReceive(app.$debugCard) { if let asked = $0 { card = asked } }
                    .onReceive(app.voice.$videoTiles) { tiles in
                        if ProcessInfo.processInfo.environment["ROOFTOP_DEBUG_FULLSCREEN"] != nil, fullscreenTileID == nil { fullscreenTileID = tiles.first?.id }
                    }
                    #endif
                    .sheet(isPresented: $showPrivacyCode) {
                        privacyCodeSheet(session)
                    }
                    .sheet(isPresented: $showSettings) { VoiceSettingsSheet() }
                    .sheet(item: $card) { PersonCard(target: $0) }
                    .sheet(isPresented: $showWatch) { WatchListSheet(watching: app.watching) }
                    .sheet(isPresented: $showSoundbox) { SoundboxSheet(box: app.soundbox) }
                    .overlay(alignment: .top) { SoundboxNote(box: app.soundbox).padding(.top, 8).allowsHitTesting(false) }
                    .fullScreenCover(isPresented: Binding(
                        get: { fullscreenTile != nil },
                        set: { if !$0 { fullscreenTileID = nil } }
                    )) {
                        if let tile = fullscreenTile {
                            let streamHeard = app.voice.hears(tile.participantID)
                            FullscreenVoiceTileView(
                                tile: tile,
                                loadingText: app.l10n.t("Chargement…", "Loading…"),
                                rotateText: app.l10n.t("Pivoter la vidéo", "Rotate the video"),
                                streamVolume: streamHeard.screenVolume,
                                streamMuted: streamHeard.screenMuted,
                                streamVolumeLabel: app.l10n.t("Volume du stream", "Stream volume"),
                                streamMuteLabel: app.l10n.t("Couper le son de cet écran", "Mute this screen's sound"),
                                streamUnmuteLabel: app.l10n.t("Remettre le son de cet écran", "Unmute this screen's sound"),
                                streamResetLabel: app.l10n.t("Revenir à 100 %", "Back to 100%"),
                                onToggleStreamMute: { app.voice.toggleScreenMute(tile.participantID) },
                                onStreamVolumeChange: { app.voice.setScreenVolume(tile.participantID, volume: ($0 * 20).rounded() / 20) }
                            ) {
                                fullscreenTileID = nil
                            }
                        }
                    }
                } else {
                    VStack(spacing: 12) {
                        Text(app.l10n.t("Aucun appel en cours", "No active call"))
                            .foregroundColor(palette.textMuted)
                        Button(app.l10n.done) { dismiss() }
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .screenGround()
                }
            }
        }
    }

    private func e2eeStatusPill(_ session: ActiveVoiceSession) -> some View {
        Button {
            if !session.privacyCode.isEmpty { showPrivacyCode = true }
        } label: {
            HStack(spacing: 8) {
                switch session.e2eeStatus {
                case .active:
                    Image(systemName: "lock.shield.fill").foregroundColor(palette.success)
                    Text("\(app.l10n.e2eeVerified) · E\(session.e2eeEpoch)")
                        .font(.ui(.caption, .semibold))
                        .foregroundColor(palette.success)
                        .lineLimit(1)
                case .negotiating:
                    ProgressView().scaleEffect(0.75)
                    Text(app.l10n.e2eeNegotiating)
                        .font(.ui(.caption, .medium))
                        .foregroundColor(palette.textSecondary)
                case .warning:
                    Image(systemName: "exclamationmark.shield.fill").foregroundColor(palette.warning)
                    Text(app.l10n.t("Vérification chiffrement requise", "E2EE verification warning"))
                        .font(.ui(.caption, .semibold))
                        .foregroundColor(palette.warning)
                case .off:
                    Image(systemName: "lock.open").foregroundColor(palette.textMuted)
                    Text("TLS / DTLS")
                        .font(.ui(.caption))
                        .foregroundColor(palette.textMuted)
                }
                Spacer()
                VoiceTimerText(session: session)
                    .font(.ui(.caption, .semibold))
                    .foregroundColor(palette.textSecondary)
                if !session.privacyCode.isEmpty {
                    Image(systemName: "info.circle").font(.icon(.caption)).foregroundColor(palette.textMuted)
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .frame(minHeight: 44)
            .background(palette.surface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(palette.border, lineWidth: 1))
        }
        .buttonStyle(.plain)
    }

    private func recordingAlertBanner(recorders: [String]) -> some View {
        let who = recorders.joined(separator: ", ")
        return HStack(spacing: 8) {
            Circle()
                .fill(palette.danger)
                .frame(width: 8, height: 8)
            Text("\(app.l10n.t("Enregistrement en cours", "Recording")): \(who)")
                .font(.ui(.caption, .semibold))
                .foregroundColor(palette.dangerText)
                .lineLimit(1)
            Spacer(minLength: 4)
            Button {
                allowVoiceInClips.toggle()
                app.store.allowVoiceInClips = allowVoiceInClips
                app.voice.resyncVoiceState()
            } label: {
                Text(allowVoiceInClips
                    ? app.l10n.t("Exclure ma voix", "Exclude my voice")
                    : app.l10n.t("Voix exclue", "Voice excluded"))
                    .font(.ui(.caption2, .semibold))
                    .foregroundColor(allowVoiceInClips ? palette.dangerText : palette.success)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 4)
                    .background(palette.surface, in: Capsule())
            }
            .buttonStyle(.plain)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(palette.danger.opacity(0.14), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(palette.danger.opacity(0.4), lineWidth: 1))
        .onAppear { allowVoiceInClips = app.store.allowVoiceInClips }
    }

    private func participantGrid(_ session: ActiveVoiceSession) -> some View {
        // A private call: the server says who is in it and who is muted, before the sound connects.
        let inCall = session.isHome ? (app.activeDMCalls[session.targetID] ?? []) : []
        let participantIDs: [String] = {
            if !inCall.isEmpty { return inCall.map(\.id) }
            if !session.isHome {
                let seated = app.voiceMembers(in: session.targetID).map(\.id)
                if !seated.isEmpty { return seated }
            }
            let lk = Array(app.voice.connectedParticipantIDs).sorted()
            return lk.isEmpty ? [app.myMemberID.isEmpty ? app.myAccountID : app.myMemberID] : lk
        }()

        return LazyVGrid(columns: [GridItem(.adaptive(minimum: 110), spacing: 14)], spacing: 14) {
            ForEach(participantIDs, id: \.self) { pid in
                let speaking = app.voice.speakingParticipantIDs.contains(pid)
                let member = app.member(for: pid)
                let name = app.memberName(for: pid)
                let caller = inCall.first(where: { $0.id == pid })
                let isMe = (pid == app.myMemberID || pid == app.myAccountID)
                let isMuted = isMe ? session.muted : (caller?.muted ?? (member?.voice?.muted == true))
                let isDeaf = isMe ? session.deafened : (caller?.deafened ?? (member?.voice?.deafened == true))
                let heard = app.voice.hears(pid)
                let unheard = heard.muted || heard.volume <= 0.01 || app.voice.silenced.contains(pid)
                let face = app.resolveChatAuthor(authorID: pid, persona: nil, isHome: session.isHome, dmTargetID: session.targetID)

                Button {
                    card = session.isHome
                        ? app.person(for: pid).map { PersonCardTarget($0) }
                        : member.map { PersonCardTarget($0, on: session.serverURL) }
                } label: {
                    VStack(spacing: 8) {
                        ZStack(alignment: .bottomTrailing) {
                            RooftopAvatarView(
                                name: name,
                                avatarID: face.avatarID,
                                serverBase: session.isHome ? nil : session.serverURL,
                                isHome: session.isHome,
                                colorHex: face.colorHex,
                                size: 62
                            )
                            .padding(3)
                            .overlay(
                                Circle()
                                    .stroke(speaking ? palette.success : Color.clear, lineWidth: 3)
                            )

                            if isMuted || isDeaf {
                                Image(systemName: isDeaf ? "headphones.slash" : "mic.slash.fill")
                                    .font(.icon(size: 11, weight: .bold))
                                    .foregroundColor(.white)
                                    .padding(5)
                                    .background(palette.danger, in: Circle())
                            } else if !isMe && (unheard || abs(heard.volume - 1) > 0.01) {
                                Image(systemName: unheard ? "speaker.slash.fill" : "speaker.wave.2.fill")
                                    .font(.icon(size: 10, weight: .bold))
                                    .foregroundColor(.white)
                                    .padding(5)
                                    .background(unheard ? palette.danger : palette.accent, in: Circle())
                            }
                        }

                        Text(name)
                            .font(.ui(.caption, .semibold))
                            .foregroundColor(palette.textPrimary)
                            .lineLimit(1)
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 14)
                    .background(palette.surface, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 16, style: .continuous)
                            .stroke(speaking ? palette.success.opacity(0.6) : palette.border, lineWidth: 1)
                    )
                    .overlay(SoundboxGlow(box: app.soundbox, id: pid))
                }
                .buttonStyle(.plain)
            }
        }
    }

    private func controlsDock(_ session: ActiveVoiceSession) -> some View {
        let buttonSize: CGFloat = VoiceEngine.canShowScreen ? 46 : 50
        return HStack(alignment: .top, spacing: VoiceEngine.canShowScreen ? 4 : 10) {
            controlButton(
                icon: session.muted ? "mic.slash.fill" : "mic.fill",
                label: session.muted ? app.l10n.unmute : app.l10n.mute,
                active: session.muted,
                activeColor: palette.danger,
                size: buttonSize
            ) {
                UIImpactFeedbackGenerator(style: .medium).impactOccurred()
                Task { await app.voice.toggleMute() }
            }

            controlButton(
                icon: session.deafened ? "headphones.slash" : "headphones",
                label: session.deafened ? app.l10n.undeafen : app.l10n.deafen,
                active: session.deafened,
                activeColor: palette.danger,
                size: buttonSize
            ) {
                UIImpactFeedbackGenerator(style: .medium).impactOccurred()
                Task { await app.voice.toggleDeafen() }
            }

            controlButton(
                icon: session.cameraEnabled ? "video.fill" : "video.slash.fill",
                label: app.l10n.camera,
                active: session.cameraEnabled,
                activeColor: palette.accent,
                size: buttonSize
            ) {
                UIImpactFeedbackGenerator(style: .light).impactOccurred()
                Task { await app.voice.toggleCamera() }
            }

            controlButton(
                icon: app.callKit.currentRoute.systemImage,
                label: app.l10n.speaker,
                active: app.callKit.currentRoute == .speaker,
                activeColor: palette.accent,
                size: buttonSize
            ) {
                UIImpactFeedbackGenerator(style: .light).impactOccurred()
                app.callKit.toggleSpeaker()
            }

            if VoiceEngine.canShowScreen {
                controlButton(
                    icon: session.screenOn ? "rectangle.on.rectangle.slash.fill" : "rectangle.on.rectangle",
                    label: app.l10n.shareScreen,
                    active: session.screenOn,
                    activeColor: palette.accent,
                    size: buttonSize
                ) {
                    UIImpactFeedbackGenerator(style: .light).impactOccurred()
                    Task { await app.voice.toggleScreen() }
                }
            }

            controlButton(
                icon: "phone.down.fill",
                label: app.l10n.leaveVoice,
                active: true,
                activeColor: palette.danger,
                size: buttonSize
            ) {
                UIImpactFeedbackGenerator(style: .heavy).impactOccurred()
                Task { await app.voice.leave() }
            }
        }
        .padding(.horizontal, VoiceEngine.canShowScreen ? 8 : 12)
        .padding(.vertical, 14)
        .background(palette.surface)
    }

    private func controlButton(icon: String, label: String, active: Bool, activeColor: Color, size: CGFloat = 50, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            VStack(spacing: 6) {
                Image(systemName: icon)
                    .font(.icon(size: size < 50 ? 18 : 19, weight: .semibold))
                    .foregroundColor(active ? .white : palette.textPrimary)
                    .frame(width: size, height: size)
                    .background(active ? activeColor : palette.surfaceElevated, in: Circle())
                Text(label)
                    .font(.ui(size: 10, weight: .medium))
                    .foregroundColor(palette.textSecondary)
                    .lineLimit(2)
                    .multilineTextAlignment(.center)
                    .minimumScaleFactor(0.8)
            }
            .frame(maxWidth: .infinity)
        }
        .buttonStyle(.plain)
    }

    private func privacyCodeSheet(_ session: ActiveVoiceSession) -> some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 20) {
                    Image(systemName: "lock.shield.fill")
                        .font(.icon(size: 46))
                        .foregroundColor(palette.success)
                    Text(app.l10n.t("Code de confidentialité vocal", "Voice Privacy Code"))
                        .font(.ui(.title3, .bold))
                        .foregroundColor(palette.textPrimary)
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                    Text(session.privacyCode)
                        .font(.system(.title3, design: .monospaced).bold())
                        .multilineTextAlignment(.center)
                        .lineLimit(nil)
                        .fixedSize(horizontal: false, vertical: true)
                        .textSelection(.enabled)
                        .frame(maxWidth: .infinity)
                        .padding()
                        .background(palette.surfaceElevated, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                        .foregroundColor(palette.textPrimary)
                    Button {
                        UIPasteboard.general.string = session.privacyCode
                        app.showToast(app.l10n.t("Code copié", "Code copied"))
                    } label: {
                        Label(app.l10n.t("Copier le code", "Copy code"), systemImage: "doc.on.doc")
                            .font(.ui(.subheadline, .semibold))
                            .padding(.horizontal, 16)
                            .padding(.vertical, 10)
                            .background(palette.surfaceElevated, in: Capsule())
                            .foregroundColor(palette.textPrimary)
                    }
                    .buttonStyle(.plain)
                    Text(app.l10n.t(
                        "OpenMLS post-quantique (X-Wing ML-KEM-768 + X25519) + SFrame. Compare ce code à voix haute pour vérifier l'absence d'intermédiaire.",
                        "Post-quantum OpenMLS (X-Wing ML-KEM-768 + X25519) + SFrame. Compare this code aloud to verify end-to-end security."
                    ))
                    .font(.ui(.footnote))
                    .foregroundColor(palette.textSecondary)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
                }
                .padding(24)
            }
            .background(palette.bg.ignoresSafeArea())
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button(app.l10n.done) { showPrivacyCode = false } } }
        }
        .presentationDetents([.medium, .large])
    }
}

/// The video of a tile. A shared screen says it is loading until its first picture, instead of staying black.
private struct VoiceTileVideo: View {
    @EnvironmentObject private var app: AppModel
    let tile: VoiceVideoTile
    let layoutMode: VideoView.LayoutMode
    let loadingText: String
    /// False again on a still screen, which sends no new picture.
    @State private var isRendering = false
    @State private var hasPicture = false

    var body: some View {
        SwiftUIVideoView(
            tile.track,
            layoutMode: layoutMode,
            // Only the front camera of this device is ever turned over.
            mirrorMode: app.voice.choices.mirror ? .auto : .off,
            pinchToZoomOptions: [.zoomIn, .zoomOut],
            isRendering: $isRendering
        )
        .onChange(of: isRendering) { rendering in
            if rendering { hasPicture = true }
        }
        .overlay {
            if tile.isScreenShare && !hasPicture {
                VStack(spacing: 8) {
                    ProgressView().tint(.white)
                    Text(loadingText)
                        .font(.ui(.caption, .semibold))
                        .foregroundColor(.white)
                }
                .allowsHitTesting(false)
            }
        }
    }
}

/// True fullscreen & landscape-ready screen share / camera viewer with persistent pinch-to-zoom.
private struct FullscreenVoiceTileView: View {
    let tile: VoiceVideoTile
    let loadingText: String
    let rotateText: String
    let streamVolume: Double
    let streamMuted: Bool
    let streamVolumeLabel: String
    let streamMuteLabel: String
    let streamUnmuteLabel: String
    let streamResetLabel: String
    let onToggleStreamMute: () -> Void
    let onStreamVolumeChange: (Double) -> Void
    let onClose: () -> Void
    @State private var showChrome = true
    @State private var turned = false

    /// Wider than tall: it opens lying down, even when the phone's rotation is locked.
    private var wide: Bool {
        guard let size = (tile.track as? Track)?.dimensions else { return tile.isScreenShare }
        return size.width > size.height
    }

    private func turn(_ lying: Bool) {
        guard UIDevice.current.userInterfaceIdiom == .phone else { return }
        turned = lying
        PhoneTurn.ask(lying)
    }

    var body: some View {
        ZStack(alignment: .top) {
            Color.black.ignoresSafeArea()

            VoiceTileVideo(tile: tile, layoutMode: .fit, loadingText: loadingText)
            .ignoresSafeArea()
            .onTapGesture {
                withAnimation(.easeInOut(duration: 0.18)) {
                    showChrome.toggle()
                }
            }

            if showChrome {
                HStack(spacing: 12) {
                    Label(
                        tile.isScreenShare ? "\(tile.displayName) · Screen" : tile.displayName,
                        systemImage: tile.isScreenShare ? "rectangle.inset.filled.and.person.filled" : "video.fill"
                    )
                    .font(.ui(.subheadline, .semibold))
                    .foregroundColor(.white)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 8)
                    .background(.ultraThinMaterial, in: Capsule())

                    Spacer()

                    if UIDevice.current.userInterfaceIdiom == .phone {
                        Button { turn(!turned) } label: {
                            Image(systemName: "rotate.right")
                                .font(.icon(size: 16, weight: .bold))
                                .foregroundColor(.white)
                                .frame(width: 40, height: 40)
                                .background(.ultraThinMaterial, in: Circle())
                        }
                        .accessibilityLabel(rotateText)
                    }

                    Button(action: onClose) {
                        Image(systemName: "xmark")
                            .font(.icon(size: 16, weight: .bold))
                            .foregroundColor(.white)
                            .frame(width: 40, height: 40)
                            .background(.ultraThinMaterial, in: Circle())
                    }
                }
                .padding(.horizontal, 16)
                .padding(.top, 12)
                .transition(.opacity)
            }

            if showChrome && tile.isScreenShare && tile.hasScreenAudio {
                VStack {
                    Spacer()
                    StreamAudioVolumeBar(
                        volume: streamVolume,
                        muted: streamMuted,
                        volumeLabel: streamVolumeLabel,
                        muteLabel: streamMuteLabel,
                        unmuteLabel: streamUnmuteLabel,
                        resetLabel: streamResetLabel,
                        overlayStyle: true,
                        onToggleMute: onToggleStreamMute,
                        onVolumeChange: onStreamVolumeChange
                    )
                    .frame(maxWidth: 360)
                    .padding(.horizontal, 20)
                    .padding(.bottom, 20)
                }
                .transition(.opacity)
            }
        }
        .statusBarHidden(!showChrome)
        .onAppear { if wide { turn(true) } }
        .onDisappear { if turned { turn(false) } }
    }
}

/// The phone laid down for a wide video, then stood up again.
@MainActor
enum PhoneTurn {
    private static var turning: Task<Void, Never>?
    private static let key = "rooftop.ios.leftLyingDown"

    static func ask(_ lying: Bool) {
        guard let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first else { return }
        UserDefaults.standard.set(lying, forKey: key)
        // Refused while a screen is still opening or closing: asked again until it is done.
        turning?.cancel()
        turning = Task {
            for _ in 0..<8 {
                scene.requestGeometryUpdate(.iOS(interfaceOrientations: lying ? .landscapeRight : .portrait)) { _ in }
                try? await Task.sleep(nanoseconds: 350_000_000)
                if Task.isCancelled || scene.interfaceOrientation.isLandscape == lying { return }
            }
        }
    }

    /// Closed in the middle of a video, the system opens the app lying down again, on a page that has no video.
    static func standUpAfterVideo() {
        if UserDefaults.standard.bool(forKey: key) { ask(false) }
    }
}
