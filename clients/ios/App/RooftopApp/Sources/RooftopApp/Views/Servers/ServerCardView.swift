import SwiftUI
import UIKit

extension AppModel {
    /// The rules on screen now, if any: those of the server shown, as it says them.
    var openRules: [String]? {
        let rules = serverInfo.rules ?? []
        let shows = ServerCard.showsRules(
            open: rulesAt == activeServerURL && !rules.isEmpty, asked: rulesAsked, onServer: selectedTab == .servers,
            ringing: incomingRing != nil, inCall: voice.session != nil
        )
        return shows ? rules : nil
    }

    private var rulesKey: String { ServerCard.readKey(activeServerURL, myMemberID) }

    /// On arrival, and when the server's rules change: shown once to whoever has not read these ones.
    func checkServerRules() {
        let runsIt = members.first { $0.id == myMemberID }?.runsServer == true
        rulesAt = ServerCard.rulesOpen(rulesAt, at: activeServerURL, serverInfo.rules ?? [], read: store.rulesRead(rulesKey), runsIt: runsIt)
    }

    /// « Rules », on the card.
    func askRules() {
        rulesAt = activeServerURL
        rulesAsked = true
    }

    /// These ones are not shown again until they change.
    func readRules(_ rules: [String]) {
        store.keepRulesRead(rulesKey, ServerCard.stamp(rules))
        rulesAt = nil
    }
}

/// The server's picture, Rooftop's mark on its own, else the letters of its name.
struct ServerLogoTile: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette
    let size: CGFloat

    var body: some View {
        let info = app.serverInfo
        let icon = info.icon.flatMap { $0.isEmpty ? nil : RooftopConfig.fileURL(fileID: $0, serverBase: app.activeServerURL, isHome: false) }
        if icon == nil, info.open == true {
            RooftopLogoMark(size: size)
        } else {
            ZStack {
                palette.accent
                Text(String(info.name.prefix(2)).uppercased()).font(.ui(size < 40 ? .caption2 : .subheadline, .bold)).foregroundColor(.white)
                if let icon {
                    CachedAsyncImage(url: icon) { $0.resizable().scaledToFill() } placeholder: { palette.surfaceElevated }
                }
            }
            .frame(width: size, height: size)
            .clipShape(RoundedRectangle(cornerRadius: size < 40 ? 8 : 12))
            .accessibilityHidden(true)
        }
    }
}

/// A server's card, under its name: its sentence, its numbers, then its site and its rules when it has them. The same as on
/// the web (`src/app/spaces/server-card.ts`) and the desktop.
struct ServerCardBody: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette
    @Environment(\.openURL) private var openURL

    var body: some View {
        let info = app.serverInfo
        let site = ServerCard.site(info.site)
        let hasRules = info.rules?.isEmpty == false
        VStack(alignment: .leading, spacing: 6) {
            if let about = info.about, !about.isEmpty {
                DirectoryDescription(raw: about).font(.ui(.footnote)).foregroundColor(palette.textSecondary).fixedSize(horizontal: false, vertical: true)
            }
            if app.serverConnected, let count = ServerCard.numbers(online: info.online, members: info.members, voice: info.voice, from: app.members) {
                either(12) { numbers(count) }.font(.ui(.caption)).foregroundColor(palette.textMuted)
                    .frame(minHeight: 16, alignment: .leading)
            } else if !app.serverConnected {
                Color.clear.frame(height: 16).accessibilityHidden(true)
            }
            if site != nil || hasRules {
                either(14) {
                    if let site {
                        link("globe", site.host, site.rest) { if let url = URL(string: site.href) { openURL(url) } }.accessibilityAddTraits(.isLink)
                    }
                    if hasRules { link("shield", app.l10n.t("Règles", "Rules")) { app.askRules() }.accessibilityIdentifier("server-rules") }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 8)
    }

    /// Side by side, or one under the other when it does not fit.
    private func either<Parts: View>(_ gap: CGFloat, @ViewBuilder _ build: () -> Parts) -> some View {
        let parts = build()
        return ViewThatFits(in: .horizontal) {
            HStack(spacing: gap) { parts }
            VStack(alignment: .leading, spacing: 4) { parts }
        }
    }

    @ViewBuilder
    private func numbers(_ count: ServerCard.Numbers) -> some View {
        HStack(spacing: 5) {
            Circle().fill(palette.success).frame(width: 7, height: 7)
            Text(said("{0} en ligne", "{0} online", count.online))
        }
        Text(said("{0} membres", "{0} members", count.members))
        Text(said("{0} en vocal", "{0} in voice", count.voice))
    }

    private func said(_ fr: String, _ en: String, _ count: Int) -> String {
        app.l10n.t(fr, en).replacingOccurrences(of: "{0}", with: String(count))
    }

    /// The host is never cut (a look-alike is told by its end), what follows it may be.
    private func link(_ symbol: String, _ words: String, _ rest: String = "", _ action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 5) {
                Image(systemName: symbol).font(.icon(.footnote, .semibold))
                HStack(spacing: 0) {
                    Text(words).font(.ui(.footnote, .semibold)).multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true).layoutPriority(1)
                    if !rest.isEmpty { Text(rest).font(.ui(.footnote)).lineLimit(1) }
                }
            }
            .foregroundColor(palette.accent)
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

/// A server's rules on arrival. One way out, its button: what scrolls is above it, whatever the height of the screen.
struct ServerRulesWindow: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette
    @State private var height: CGFloat = 320

    var body: some View {
        if let rules = app.openRules {
            ZStack {
                Color.black.opacity(0.6).ignoresSafeArea().onTapGesture {}.accessibilityHidden(true)
                card(rules).padding(16)
            }
            .accessibilityElement(children: .contain)
            .accessibilityAddTraits(.isModal)
            .onAppear { UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil) }
        }
    }

    private func card(_ rules: [String]) -> some View {
        VStack(spacing: 0) {
            ScrollView {
                words(rules).background(GeometryReader { box in Color.clear.preference(key: CardHeight.self, value: box.size.height) })
            }
            .frame(maxHeight: height)
            .onPreferenceChange(CardHeight.self) { next in
                guard next > 0, abs(next - height) > 1 else { return }
                var tx = Transaction()
                tx.disablesAnimations = true
                withTransaction(tx) { height = next }
            }
            Rectangle().fill(palette.border).frame(height: 1)
            CardButton(app.l10n.t("J'ai lu, j'entre", "I've read them, let me in"), nil, .main) { app.readRules(rules) }
                .accessibilityIdentifier("server-rules-enter")
                .padding(.horizontal, 20)
                .padding(.vertical, 12)
        }
        .frame(maxWidth: 440)
        .background(palette.surface)
        .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).stroke(palette.border, lineWidth: 1))
    }

    private func words(_ rules: [String]) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            if let banner = app.serverInfo.banner, !banner.isEmpty,
               let url = RooftopConfig.fileURL(fileID: banner, serverBase: app.activeServerURL, isHome: false) {
                CachedAsyncImage(url: url) { $0.resizable().scaledToFill() } placeholder: { palette.surfaceElevated }
                    .frame(maxWidth: .infinity)
                    .frame(height: 110)
                    .clipped()
                    .accessibilityHidden(true)
            }
            VStack(alignment: .leading, spacing: 12) {
                ServerLogoTile(size: 48)
                Text(app.l10n.t("Bienvenue sur {0}", "Welcome to {0}").replacingOccurrences(of: "{0}", with: app.serverInfo.name))
                    .font(.ui(.title3, .bold))
                    .foregroundColor(palette.textPrimary)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityAddTraits(.isHeader)
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(Array(rules.enumerated()), id: \.offset) { at, rule in
                        Rectangle().fill(palette.border).frame(height: 1)
                        HStack(alignment: .top, spacing: 12) {
                            Text("\(at + 1)")
                                .font(.ui(.caption2, .semibold))
                                .foregroundColor(palette.textSecondary)
                                .frame(minWidth: 22, minHeight: 22)
                                .background(palette.surfaceHighlight, in: Circle())
                            Text(rule)
                                .font(.ui(.subheadline, .semibold))
                                .foregroundColor(palette.textPrimary)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        .padding(.vertical, 10)
                        .accessibilityElement(children: .combine)
                    }
                }
            }
            .padding(20)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}
