import SwiftUI
import UIKit

public struct RooftopRootView: View {
    @StateObject private var app: AppModel
    @State private var bubble: ChatDestination?
    @StateObject private var tabAvatarLoader = TabBarUserAvatarLoader()
    @Environment(\.colorScheme) private var systemColorScheme
    @Environment(\.displayScale) private var displayScale
    @Environment(\.accessibilityReduceTransparency) private var plain
    @Environment(\.scenePhase) private var scenePhase
    @State private var wizzOffset: CGSize = .zero

    @MainActor
    public init(app: AppModel? = nil) {
        RooftopFont.dressSystemBars()
        self._app = StateObject(wrappedValue: app ?? AppModel())
    }

    private var activePalette: RooftopPalette {
        RooftopPalette.palette(for: app.themeChoice.resolve(systemColorScheme: systemColorScheme))
    }

    /// « Reduce Transparency » asks for plain grounds.
    private var shownAmbiance: RooftopAmbiance { plain ? .off : app.ambiance }

    public var body: some View {
        Group {
            if app.isBootstrapping {
                launchSplash
            } else if app.onOwnServersOnly && !app.signInAsked {
                mainShell
            } else if !app.account.signedIn || (!app.accountUnheard && (app.account.name ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty) {
                SignInView()
            } else {
                mainShell
            }
        }
        .environmentObject(app)
        .environment(\.font, .ui(.body))
        .environment(\.rooftopPalette, activePalette)
        .environment(\.rooftopAmbiance, shownAmbiance)
        .environment(\.layoutDirection, app.lang.isRTL ? .rightToLeft : .leftToRight)
        .preferredColorScheme(app.themeChoice == .system ? nil : (activePalette.isLight ? .light : .dark))
        .tint(activePalette.accent)
        .overlay(alignment: .top) {
            RootTopOverlays(palette: activePalette)
                .environmentObject(app)
        }
        .overlay {
            if !app.isBootstrapping && app.appUpdateStatus.requiresBlockingUpdate {
                requiredUpdateOverlay(app.appUpdateStatus)
            }
        }
        .sheet(isPresented: $app.showVoiceStage, onDismiss: { app.voiceStageClosed() }) {
            VoiceStageView()
                .environmentObject(app)
                .environment(\.rooftopPalette, activePalette)
                .environment(\.rooftopAmbiance, shownAmbiance)
        }
        .sheet(isPresented: $app.showWhatsNew, onDismiss: { app.checkPendingShareIntake() }) {
            WhatsNewSheet()
                .environmentObject(app)
                .environment(\.rooftopPalette, activePalette)
        }
        .sheet(isPresented: $app.showFeedback, onDismiss: { app.checkPendingShareIntake() }) {
            FeedbackSheet()
                .environmentObject(app)
                .environment(\.rooftopPalette, activePalette)
        }
        .sheet(item: $app.pendingShare, onDismiss: { app.checkPendingShareIntake() }) { payload in
            SendToSheet(payload: payload)
                .environmentObject(app)
                .environment(\.rooftopPalette, activePalette)
        }
        #if DEBUG
        .sheet(item: Binding(get: { app.showVoiceStage ? nil : app.debugCard }, set: { if $0 == nil { app.debugCard = nil } })) {
            PersonCard(target: $0)
                .environmentObject(app)
                .environment(\.rooftopPalette, activePalette)
        }
        #endif
        .task {
            PhoneTurn.standUpAfterVideo()
            await app.bootstrap()
        }
        .task(id: shownAmbiance) { await AmbiancePictures.shared.show(shownAmbiance) }
        .onChange(of: scenePhase) { phase in
            app.handleScenePhase(phase)
        }
        .onOpenURL { url in
            app.handleIncomingURL(url)
        }
        .onReceive(NotificationCenter.default.publisher(for: RooftopEvents.openURL)) { note in
            if let url = note.object as? URL {
                app.handleIncomingURL(url)
            }
        }
        .alert(
            app.pendingFriendLinkConfirm?.incomingAskID != nil
                ? app.l10n.t("Accepter cette demande d'ami ?", "Accept this friend request?")
                : app.l10n.t("Ajouter cet ami sur Rooftop ?", "Add this friend on Rooftop?"),
            isPresented: Binding(
                get: { app.pendingFriendLinkConfirm != nil },
                set: { if !$0 { app.cancelPendingFriendLink() } }
            ),
            presenting: app.pendingFriendLinkConfirm
        ) { prompt in
            Button(prompt.incomingAskID != nil ? app.l10n.t("Accepter", "Accept") : app.l10n.t("Ajouter", "Add")) {
                app.confirmPendingFriendLink()
            }
            Button(app.l10n.t("Plus tard", "Later"), role: .cancel) {
                app.cancelPendingFriendLink()
            }
        } message: { prompt in
            Text("@\(prompt.pseudo)")
        }
        .onReceive(NotificationCenter.default.publisher(for: RooftopEvents.deviceDidShake)) { _ in
            guard app.account.signedIn, !app.showFeedback else { return }
            app.openFeedbackWithSnapshot(reuseExisting: false)
        }
        .onChange(of: app.wizzPulseCount) { _ in
            // Authentic 10-step 600 ms diagonal MSN Wizz shake matching Desktop/Web.
            let steps: [CGSize] = [
                CGSize(width: -8, height: 3),
                CGSize(width: 8, height: -3),
                CGSize(width: -7, height: 4),
                CGSize(width: 7, height: -4),
                CGSize(width: -4, height: -4),
                CGSize(width: 4, height: 4),
                CGSize(width: -5, height: 3),
                CGSize(width: 5, height: -3),
                CGSize(width: -3, height: 1),
                .zero,
            ]
            for (idx, step) in steps.enumerated() {
                DispatchQueue.main.asyncAfter(deadline: .now() + Double(idx) * 0.058) {
                    withAnimation(.linear(duration: 0.055)) {
                        wizzOffset = step
                    }
                }
            }
        }
        .offset(x: wizzOffset.width, y: wizzOffset.height)
    }

    private var launchSplash: some View {
        ZStack {
            Color(hex: 0x0B0B10).ignoresSafeArea()
            VStack(spacing: 18) {
                RooftopLogoMark(size: 80)
                ProgressView()
                    .tint(activePalette.accent)
            }
        }
    }

    // Keep the icon stable while the call dock is visible. UIKit still highlights the tab.
    private var highlightProfileAvatar: Bool {
        app.selectedTab == .profile && app.voice.session == nil
    }

    private var profileTabAvatarKey: String {
        let name = app.myHandle ?? "Rooftop"
        let avatar = app.myAvatar ?? ""
        let color = app.myColor
        let selected = highlightProfileAvatar ? "1" : "0"
        return "\(name)|\(avatar)|\(color)|\(app.myStatus.rawValue)|\(selected)|\(activePalette.id.rawValue)|\(Int(displayScale.rounded()))"
    }

    private func syncProfileTabAvatar() {
        tabAvatarLoader.update(
            name: app.myHandle ?? "Rooftop",
            avatarID: app.myAvatar,
            colorHex: app.myColor,
            status: app.myStatus,
            selected: highlightProfileAvatar,
            palette: activePalette,
            scale: displayScale
        )
    }

    private var mainShell: some View {
        ZStack(alignment: .bottom) {
            GeometryReader { area in
                tabs
                    .simultaneousGesture(
                        DragGesture(minimumDistance: 24)
                            .onEnded { drag in
                                guard app.activeChat == nil,
                                      let tab = app.selectedTab.swiped(
                                        among: app.tabs,
                                        startY: drag.startLocation.y, height: area.size.height,
                                        dx: drag.translation.width, dy: drag.translation.height
                                      ) else { return }
                                app.selectedTab = tab
                            }
                    )
            }

            if let voiceSession = app.voice.session, app.activeChat == nil {
                compactVoicePill(voiceSession)
                    .padding(.horizontal, 12)
                    .padding(.bottom, 58)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
            }

            // Over the server alone: the rest of the app is not held by the rules of one server.
            ServerRulesWindow()

            if let pendingRating = app.pendingCallRating, app.incomingRing == nil {
                CallRatingCard(pending: pendingRating, palette: activePalette)
                    .padding(.horizontal, 14)
                    .padding(.bottom, app.activeChat == nil ? 62 : 14)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
            }
        }
        .animation(.spring(response: 0.28), value: app.pendingCallRating)
        .onChange(of: app.myAccountID) { _ in bubble = nil }
        .sheet(item: $bubble) { destination in
            NavigationStack {
                ChatView(destination: destination)
                    .id(destination.id)
                    .toolbar {
                        ToolbarItem(placement: .navigationBarLeading) {
                            Button { bubble = nil } label: { Image(systemName: "chevron.down") }
                                .accessibilityLabel(app.l10n.t("Réduire", "Minimize"))
                        }
                    }
            }
            .presentationDetents([.fraction(0.82), .large])
            .presentationDragIndicator(.visible)
        }
    }

    // Keep only identifiers. Resolve current names and access before displaying any shortcut.
    private var recentChats: [HomeChat] {
        app.recentDMs.compactMap { id in
            guard app.dmPrefs[id]?.hidden != true, !app.blockedUsers.contains(where: { $0.id == id }) else { return nil }
            if let friend = app.friends.first(where: { $0.id == id }) {
                return HomeChat(id: id, title: friend.homeName, avatar: friend.avatar, color: friend.color, isGroup: false, unread: friend.unread, lastAt: friend.lastAt)
            }
            guard let group = app.groups.first(where: { $0.id == id }) else { return nil }
            return HomeChat(id: id, title: group.displayTitle, avatar: group.icon, color: nil, isGroup: true, unread: group.unread, lastAt: group.lastAt)
        }
    }

    @ViewBuilder private var recentBar: some View {
        let chats = recentChats
        if !chats.isEmpty && app.activeChat == nil && app.voice.session == nil {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    ForEach(chats) { item in
                        Button {
                            bubble = .direct(targetID: item.id, title: item.title, isGroup: item.isGroup)
                        } label: {
                            RooftopAvatarView(name: item.title, avatarID: item.avatar, colorHex: item.color, size: 42)
                                .frame(width: 50, height: 50)
                                .overlay(alignment: .bottomTrailing) {
                                    if item.unread > 0 {
                                        Text(item.unread > 99 ? "99+" : String(item.unread))
                                            .font(.ui(.caption, .semibold))
                                            .foregroundColor(activePalette.textPrimary)
                                            .padding(4).background(activePalette.surfaceElevated, in: Capsule())
                                    }
                                }
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(item.title)
                        .accessibilityValue(item.unread > 0 ? String(item.unread) : "")
                        .contextMenu {
                            Button(app.l10n.t("Fermer", "Close"), role: .destructive) {
                                app.recentDMs.removeAll { $0 == item.id }
                            }
                        }
                    }
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 4)
            }
            .background(activePalette.bg)
        }
    }

    private var tabs: some View {
        TabView(selection: $app.selectedTab) {
            if app.tabs.contains(.home) {
                HomeView()
                    .safeAreaInset(edge: .bottom, spacing: 0) { recentBar }
                    .tabItem {
                        Label(app.l10n.tabHome, systemImage: "house.fill")
                    }
                    .tag(AppTab.home)
            }

            ServersView()
                .safeAreaInset(edge: .bottom, spacing: 0) { recentBar }
                .tabItem {
                    Label(app.l10n.tabServers, systemImage: "globe")
                }
                .badge(app.totalServerMentions)
                .tag(AppTab.servers)

            if app.tabs.contains(.messages) {
                MessagesView()
                    .safeAreaInset(edge: .bottom, spacing: 0) { recentBar }
                    .tabItem {
                        Label(app.l10n.tabMessages, systemImage: "bubble.left.and.bubble.right.fill")
                    }
                    .badge(app.totalUnreadDMs)
                    .tag(AppTab.messages)
            }

            ProfileView()
                .tabItem {
                    Image(uiImage: tabAvatarLoader.tabBarImage)
                        .renderingMode(.original)
                    Text(app.l10n.tabProfile)
                }
                .badge(app.securityAlertMessage != nil ? "!" : nil)
                .tag(AppTab.profile)
        }
        .onAppear { syncProfileTabAvatar() }
        .onChange(of: profileTabAvatarKey) { _ in syncProfileTabAvatar() }
    }

    private func compactVoicePill(_ session: ActiveVoiceSession) -> some View {
        HStack(spacing: 8) {
            Button {
                app.showVoiceStage = true
            } label: {
                HStack(spacing: 8) {
                    Circle()
                        .fill(session.connected ? activePalette.success : activePalette.warning)
                        .frame(width: 9, height: 9)
                    VStack(alignment: .leading, spacing: 1) {
                        HStack(spacing: 4) {
                            Text(session.label)
                                .font(.ui(.subheadline, .semibold))
                                .foregroundColor(activePalette.textPrimary)
                                .lineLimit(1)
                            if session.e2eeStatus == .active {
                                Image(systemName: "lock.shield.fill")
                                    .font(.icon(.caption2))
                                    .foregroundColor(activePalette.success)
                            }
                        }
                        HStack(spacing: 4) {
                            Text(session.connected ? session.serverName : app.l10n.voiceConnecting)
                                .lineLimit(1)
                            Text("·")
                            VoiceTimerText(session: session)
                        }
                        .font(.ui(.caption2))
                        .foregroundColor(activePalette.textMuted)
                    }
                }
            }
            .buttonStyle(.plain)

            Spacer(minLength: 4)

            Button {
                UIImpactFeedbackGenerator(style: .light).impactOccurred()
                Task { await app.voice.toggleMute() }
            } label: {
                Image(systemName: session.muted ? "mic.slash.fill" : "mic.fill")
                    .font(.icon(size: 14, weight: .semibold))
                    .foregroundColor(session.muted ? .white : activePalette.textPrimary)
                    .frame(width: 32, height: 32)
                    .background(session.muted ? activePalette.danger : activePalette.surfaceHighlight, in: Circle())
            }

            Button {
                UIImpactFeedbackGenerator(style: .light).impactOccurred()
                Task { await app.voice.toggleDeafen() }
            } label: {
                Image(systemName: session.deafened ? "headphones.slash" : "headphones")
                    .font(.icon(size: 13, weight: .semibold))
                    .foregroundColor(session.deafened ? .white : activePalette.textPrimary)
                    .frame(width: 32, height: 32)
                    .background(session.deafened ? activePalette.danger : activePalette.surfaceHighlight, in: Circle())
            }

            Button {
                UIImpactFeedbackGenerator(style: .medium).impactOccurred()
                Task { await app.voice.leave() }
            } label: {
                Image(systemName: "phone.down.fill")
                    .font(.icon(size: 13, weight: .semibold))
                    .foregroundColor(.white)
                    .frame(width: 32, height: 32)
                    .background(activePalette.danger, in: Circle())
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(activePalette.surfaceElevated, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .stroke(activePalette.success.opacity(0.35), lineWidth: 1)
        )
        .shadow(color: .black.opacity(0.28), radius: 12, y: 4)
    }

    private func requiredUpdateOverlay(_ status: AppUpdateStatus) -> some View {
        ZStack {
            activePalette.bg.ignoresSafeArea()
            VStack(spacing: 18) {
                RooftopLogoMark(size: 72)
                Text(app.l10n.t("Mettre à jour Rooftop", "Update Rooftop"))
                    .font(.ui(.title2, .bold))
                    .foregroundColor(activePalette.textPrimary)
                    .multilineTextAlignment(.center)
                Text(app.l10n.t(
                    "Cette version n'est plus prise en charge. Mets à jour Rooftop sur l'App Store pour continuer.",
                    "This version is no longer supported. Update Rooftop from the App Store to continue."
                ))
                    .font(.ui(.body))
                    .foregroundColor(activePalette.textSecondary)
                    .multilineTextAlignment(.center)
                Button {
                    app.openAppStoreForUpdate()
                } label: {
                    Text("\(app.l10n.t("Mettre à jour sur l'App Store", "Update on App Store")) · \(status.latestVersion)")
                        .font(.ui(.headline, .semibold))
                        .foregroundColor(.white)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 14)
                        .background(activePalette.accent, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                }
                .buttonStyle(.plain)
                .padding(.top, 6)
            }
            .padding(28)
            .frame(maxWidth: 360)
        }
    }
}

/// Isolated top overlay view so transient toast, incoming call, and soft-update updates
/// do not force `RooftopRootView` to re-evaluate the 4-tab `TabView` body.
private struct RootTopOverlays: View {
    @EnvironmentObject private var app: AppModel
    let palette: RooftopPalette

    var body: some View {
        VStack(spacing: 8) {
            if let ring = app.incomingRing {
                incomingCallBanner(ring)
            } else if (app.account.signedIn || app.onOwnServersOnly) && !app.isBootstrapping && app.appUpdateStatus.showSoftBanner {
                softUpdateBanner(app.appUpdateStatus)
            }
            if let alert = app.securityAlertMessage {
                securityAlertBanner(alert)
            }
            if let toast = app.toastMessage {
                HStack(spacing: 12) {
                    Text(toast)
                        .font(.ui(.subheadline, .medium))
                        .multilineTextAlignment(.leading)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.vertical, 10)
                    if app.toastRetry != nil {
                        Button { app.retryFromToast() } label: {
                            Text(app.l10n.t("Réessayer", "Retry"))
                                .font(.ui(.subheadline, .bold))
                                .underline()
                                .frame(minHeight: 44)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                    }
                }
                .foregroundColor(palette.textPrimary)
                .padding(.horizontal, 16)
                .background(
                    RoundedRectangle(cornerRadius: 14, style: .continuous)
                        .fill(palette.surfaceElevated)
                        .overlay(
                            RoundedRectangle(cornerRadius: 14, style: .continuous)
                                .stroke(palette.border, lineWidth: 1)
                        )
                )
                .shadow(color: .black.opacity(0.35), radius: 12, y: 4)
                .transition(.move(edge: .top).combined(with: .opacity))
            }
        }
        .padding(.top, 10)
        .padding(.horizontal, 16)
        .animation(.spring(response: 0.3), value: app.toastMessage)
        .animation(.spring(response: 0.3), value: app.securityAlertMessage)
        .animation(.spring(response: 0.3), value: app.incomingRing)
        .animation(.spring(response: 0.3), value: app.appUpdateStatus.showSoftBanner)
    }

    private func securityAlertBanner(_ message: String) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .top, spacing: 10) {
                Image(systemName: "shield.lefthalf.filled")
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundColor(palette.warning)
                    .padding(.top, 2)
                Text(message)
                    .font(.ui(.subheadline, .medium))
                    .foregroundColor(palette.textPrimary)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Button {
                    app.dismissSecurityAlert()
                } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 12, weight: .bold))
                        .foregroundColor(palette.textMuted)
                        .frame(width: 28, height: 28)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(app.l10n.t("Fermer l'alerte", "Dismiss alert"))
            }
            HStack {
                Spacer()
                Button {
                    app.openDevicesForSecurityAlert()
                } label: {
                    Text(app.l10n.t("Vérifier mes appareils", "Review my devices"))
                        .font(.ui(.footnote, .semibold))
                        .foregroundColor(.white)
                        .padding(.horizontal, 12)
                        .padding(.vertical, 7)
                        .background(palette.accent, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                }
                .buttonStyle(.plain)
            }
        }
        .padding(12)
        .background(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .fill(palette.surfaceElevated)
                .overlay(
                    RoundedRectangle(cornerRadius: 14, style: .continuous)
                        .stroke(palette.warning.opacity(0.6), lineWidth: 1)
                )
        )
        .shadow(color: .black.opacity(0.35), radius: 12, y: 4)
        .transition(.move(edge: .top).combined(with: .opacity))
    }

    private func incomingCallBanner(_ ring: IncomingRing) -> some View {
        HStack(spacing: 12) {
            RooftopAvatarView(name: ring.callerName, isHome: true, size: 40, status: "online")
            VStack(alignment: .leading, spacing: 2) {
                Text(ring.callerName)
                    .font(.ui(.headline))
                    .foregroundColor(palette.textPrimary)
                Text(app.l10n.t("Appel entrant…", "Incoming call…"))
                    .font(.ui(.caption))
                    .foregroundColor(palette.textSecondary)
            }
            Spacer()
            Button {
                app.declineIncomingRing()
            } label: {
                Image(systemName: "phone.down.fill")
                    .foregroundColor(.white)
                    .frame(width: 38, height: 38)
                    .background(palette.danger, in: Circle())
            }
            Button {
                app.acceptIncomingRing()
            } label: {
                Image(systemName: "phone.fill")
                    .foregroundColor(.white)
                    .frame(width: 38, height: 38)
                    .background(palette.success, in: Circle())
            }
        }
        .padding(12)
        .background(palette.surfaceElevated, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).stroke(palette.accent.opacity(0.4), lineWidth: 1))
        .shadow(color: .black.opacity(0.3), radius: 12, y: 4)
    }

    private func softUpdateBanner(_ status: AppUpdateStatus) -> some View {
        HStack(spacing: 10) {
            Image(systemName: "arrow.down.circle.fill")
                .font(.icon(.headline, .semibold))
                .foregroundColor(palette.accent)
            VStack(alignment: .leading, spacing: 1) {
                Text(app.l10n.t("Nouvelle version disponible", "New version available"))
                    .font(.ui(.subheadline, .semibold))
                    .foregroundColor(palette.textPrimary)
                    .lineLimit(1)
                Text("Rooftop \(status.latestVersion)")
                    .font(.ui(.caption))
                    .foregroundColor(palette.textMuted)
                    .lineLimit(1)
            }
            Spacer(minLength: 4)
            Button {
                app.openAppStoreForUpdate()
            } label: {
                Text(app.l10n.t("Mettre à jour", "Update"))
                    .font(.ui(.caption, .bold))
                    .foregroundColor(.white)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 7)
                    .background(palette.accent, in: Capsule())
            }
            .buttonStyle(.plain)
            Button {
                app.dismissAppUpdateBanner()
            } label: {
                Image(systemName: "xmark")
                    .font(.icon(.caption, .semibold))
                    .foregroundColor(palette.textMuted)
                    .frame(width: 28, height: 28)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .background(palette.surfaceElevated, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).stroke(palette.accent.opacity(0.35), lineWidth: 1))
        .shadow(color: .black.opacity(0.25), radius: 10, y: 4)
        .transition(.move(edge: .top).combined(with: .opacity))
    }
}

extension AppTab {
    // Limit horizontal tab navigation to the bottom bar so lists, carousels and replies keep their gestures.
    func swiped(
        among tabs: [AppTab] = [.home, .servers, .messages, .profile], startY: CGFloat, height: CGFloat, dx: CGFloat, dy: CGFloat
    ) -> AppTab? {
        guard height > 0, startY >= height - 49, startY <= height,
              abs(dx) >= 48, abs(dx) > 2 * abs(dy) else { return nil }
        guard let index = tabs.firstIndex(of: self) else { return nil }
        let next = index + (dx < 0 ? 1 : -1)
        return tabs.indices.contains(next) ? tabs[next] : nil
    }
}
