import SwiftUI

/// The crates, opened in the page itself, and the badges one collects.
public struct DropsInventoryView: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette
    @Environment(\.accessibilityReduceMotion) private var still

    @State private var step = CrateStep.closed
    @State private var refused = false
    @State private var shaking = false

    /// How long the lid takes, even when the server is quicker, and how long it may stay silent.
    private static let lid: UInt64 = 900_000_000, patience: UInt64 = 10_000_000_000

    public init() {}

    private var waiting: [LootCrate] { app.inventory.toOpen }

    public var body: some View {
        ScrollViewReader { page in
            ScrollView {
                VStack(spacing: 14) {
                    crate(page)
                    collection.id("collection")
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 12)
            }
        }
        .screenGround()
        .navigationTitle(app.l10n.dropsAndBadges)
        .safeAreaInset(edge: .bottom) {
            if app.voice.session != nil { Color.clear.frame(height: 64) }
        }
        .onAppear { app.homeSocket.refreshInventory() }
        .refreshable { app.homeSocket.refreshInventory() }
        .onChange(of: app.openedCrate) { crate in reveal(crate) }
        .onDisappear { app.openedCrate = nil }
        #if DEBUG
        .task {
            guard ProcessInfo.processInfo.environment["ROOFTOP_DEBUG_ROUTE"] == "loot:open" else { return }
            while waiting.isEmpty { try? await Task.sleep(nanoseconds: 100_000_000) }
            if let first = waiting.first { open(first) }
        }
        #endif
    }

    // MARK: - The crate

    private func open(_ crate: LootCrate) {
        refused = false
        guard app.homeConnected else { refused = true; return }
        step = .opening(crate)
        app.openLootCrate(crate)
        Task {
            try? await Task.sleep(nanoseconds: Self.patience)
            if step.gaveUp(on: crate.id) { refused = true }
        }
    }

    private func reveal(_ crate: LootCrate?) {
        guard let crate else { return }
        Task {
            if case .opening = step, !still { try? await Task.sleep(nanoseconds: Self.lid) }
            guard app.openedCrate == crate else { return }
            withAnimation(still ? nil : .spring(response: 0.4, dampingFraction: 0.7)) { step.opened(crate) }
            refused = false
            UINotificationFeedbackGenerator().notificationOccurred(.success)
        }
    }

    @ViewBuilder private func crate(_ page: ScrollViewProxy) -> some View {
        switch step {
        case .won(let crate): won(crate, page)
        // Held: the server says it is open before its lid has moved.
        case .opening(let crate): closed(crate, opening: true)
        case .closed:
            if let next = waiting.first { closed(next, opening: false) } else {
                Text(app.l10n.t("Aucun coffre en attente", "No crates waiting"))
                    .font(.ui(.subheadline))
                    .foregroundColor(palette.textMuted)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(16)
                    .background(palette.surfaceElevated, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            }
        }
    }

    private func closed(_ crate: LootCrate, opening: Bool) -> some View {
        VStack(spacing: 10) {
            picture(opening ? "lootbox-cracked" : "lootbox-closed")
                .rotationEffect(.degrees(opening && shaking ? 2.5 : 0))
                .animation(opening && !still ? .easeInOut(duration: 0.09).repeatForever(autoreverses: true) : .default, value: shaking)
                .onAppear { shaking = opening }
            Text(LootBadge.of(crate)?.crate(app.l10n) ?? "Lootbox")
                .font(.ui(.title3, .bold))
                .foregroundColor(palette.textPrimary)
                .multilineTextAlignment(.center)
            if opening {
                Text(app.l10n.t("Ouverture en cours…", "Opening crate…")).font(.ui(.subheadline)).foregroundColor(palette.textSecondary)
            } else if refused {
                Text(app.l10n.t("Impossible d'ouvrir ce coffre pour le moment. Réessaie.", "Could not open this lootbox right now. Please try again."))
                    .font(.ui(.subheadline))
                    .foregroundColor(palette.dangerText)
                    .multilineTextAlignment(.center)
            }
            CardButton(app.l10n.openCrate, nil, .main, busy: opening) { open(crate) }
                .accessibilityIdentifier("loot-open")
        }
        .modifier(CratePanel(edge: palette.border))
    }

    private func won(_ crate: LootCrate, _ page: ScrollViewProxy) -> some View {
        let badge = LootBadge.of(crate)
        let mine = badge.flatMap { app.inventory.badge($0) }
        return VStack(spacing: 8) {
            picture(badge == .early26 ? "lootbox-open" : "lootbox-open-empty")
                .overlay {
                    if let badge, badge != .early26, let image = RooftopAssets.badgeImage(for: badge.rawValue) {
                        Image(uiImage: image).interpolation(.none).resizable().scaledToFit().frame(width: 44, height: 44).offset(x: 10, y: -28)
                    }
                }
            HStack(spacing: 7) {
                Image(systemName: "sparkles").font(.icon(.footnote, .semibold))
                Text(app.l10n.t("Objet obtenu !", "Unlocked!")).font(.ui(.footnote, .semibold))
            }
            .foregroundColor(palette.warning)
            Text(badge?.name ?? "Badge").font(.ui(.title2, .bold)).foregroundColor(palette.textPrimary).accessibilityAddTraits(.isHeader)
            if mine?.equipped == true {
                Text(app.l10n.t("Badge équipé sur ton profil.", "Badge equipped on your profile.")).font(.ui(.subheadline)).foregroundColor(palette.textSecondary)
            }
            VStack(spacing: 8) {
                if let next = waiting.first {
                    CardButton(app.l10n.t("Ouvrir le suivant ({0})", "Open next ({0})").replacingOccurrences(of: "{0}", with: "\(waiting.count)"), nil, .main) { open(next) }
                } else {
                    CardButton(app.l10n.t("Voir ma collection", "View collection"), nil, .main) {
                        withAnimation(still ? nil : .default) { page.scrollTo("collection", anchor: .top) }
                    }
                }
                if let mine {
                    CardButton(mine.equipped ? app.l10n.t("Masquer du profil", "Hide on profile") : app.l10n.t("Équiper sur mon profil", "Equip on profile"), nil) { app.toggleBadgeEquipped(mine) }
                        .accessibilityIdentifier("loot-hide")
                }
            }
            .padding(.top, 4)
        }
        .modifier(CratePanel(edge: palette.warning))
    }

    private func picture(_ name: String) -> some View {
        Group {
            if let image = RooftopAssets.uiImage(named: name) { Image(uiImage: image).resizable().scaledToFit() }
        }
        .frame(height: 150)
        .accessibilityHidden(true)
    }

    // MARK: - The collection

    private var visibleBadges: [LootBadge] {
        LootBadge.allCases.filter { badge in
            !badge.isRetired
                || app.inventory.badge(badge) != nil
                || waiting.contains(where: { LootBadge.of($0) == badge })
        }
    }

    private var collection: some View {
        VStack(spacing: 8) {
            HStack {
                Text(app.l10n.t("Badges à collectionner", "Badges to collect")).font(.ui(.callout, .semibold))
                Spacer()
                Text("\(visibleBadges.filter { app.inventory.badge($0) != nil }.count) / \(visibleBadges.count)").font(.ui(.callout, .semibold))
            }
            .foregroundColor(palette.textPrimary)
            .padding(.vertical, 6)
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isHeader)
            ForEach(visibleBadges) { row($0) }
        }
    }

    @ViewBuilder private func row(_ badge: LootBadge) -> some View {
        if let mine = app.inventory.badge(badge) {
            Button { app.toggleBadgeEquipped(mine) } label: {
                line(badge, mine.equipped ? app.l10n.t("Débloqué", "Unlocked") : "\(app.l10n.t("Débloqué", "Unlocked")) · \(app.l10n.t("Masqué", "Hidden"))") {
                    Image(systemName: mine.equipped ? "checkmark.circle.fill" : "circle")
                        .font(.icon(.title2))
                        .symbolRenderingMode(.palette)
                        .foregroundStyle(mine.equipped ? .white : palette.border, palette.accent)
                }
            }
            .buttonStyle(.plain)
            .accessibilityHint(mine.equipped ? app.l10n.t("Masquer du profil", "Hide on profile") : app.l10n.t("Équiper sur mon profil", "Equip on profile"))
        } else {
            line(badge, badge.how(app.l10n)) { EmptyView() }
        }
    }

    private func line<Mark: View>(_ badge: LootBadge, _ sub: String, @ViewBuilder mark: () -> Mark) -> some View {
        HStack(spacing: 14) {
            if let image = RooftopAssets.badgeImage(for: badge.rawValue) {
                Image(uiImage: image).interpolation(.none).resizable().scaledToFit().frame(width: 30, height: 30).accessibilityHidden(true)
            }
            VStack(alignment: .leading, spacing: 3) {
                Text(badge.name).font(.ui(.subheadline, .semibold)).foregroundColor(palette.textPrimary)
                Text(sub).font(.ui(.footnote)).foregroundColor(palette.textMuted).fixedSize(horizontal: false, vertical: true)
                if badge == .early26, let minutes = app.inventory.early26Minutes {
                    HStack(spacing: 10) {
                        ProgressView(value: Double(minutes), total: 10).tint(palette.accent)
                        Text("\(minutes) / 10 min").font(.ui(.caption, .semibold)).foregroundColor(palette.textSecondary)
                    }
                    .padding(.top, 2)
                    .accessibilityElement(children: .combine)
                }
            }
            Spacer(minLength: 8)
            mark()
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
        .frame(maxWidth: .infinity, minHeight: 58, alignment: .leading)
        .background(palette.surfaceElevated, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .contentShape(Rectangle())
    }
}

private struct CratePanel: ViewModifier {
    @Environment(\.rooftopPalette) private var palette
    let edge: Color

    func body(content: Content) -> some View {
        content
            .padding(20)
            .frame(maxWidth: .infinity)
            .background(palette.surfaceElevated, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 20, style: .continuous).stroke(edge, lineWidth: 1))
    }
}
