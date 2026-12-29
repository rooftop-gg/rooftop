import SwiftUI

/// Mobile-first Chat Style customizer bottom sheet mirroring `shared/text-style-contract.json::mobileFirstSections`:
/// preview -> presets -> color -> formats -> effects -> color2 -> font -> frame -> readerView.
/// Uses the exact same `RooftopMessageTextView` base component as chat rows for zero-drift WYSIWYG preview.
public struct ChatStyleSheetView: View {
    public let sampleDraft: String

    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette
    @Environment(\.dismiss) private var dismiss

    public init(sampleDraft: String = "") {
        self.sampleDraft = sampleDraft
    }

    private var isFrench: Bool {
        app.lang == .fr
    }

    private var currentProfile: UserProfile {
        app.activeUserProfile()
    }

    private var currentStyle: ChatStyle? {
        RooftopChatStyleEngine.cleanChatStyle(currentProfile.style ?? app.myStyle)
    }

    private var currentColor: String {
        RooftopChatStyleEngine.bannerColor(currentProfile.color ?? app.myProfileColor)
    }

    private var currentMode: ChatColorMode {
        ChatColorMode.fromWire(currentStyle?.mode)
    }

    private var currentFont: ChatFont {
        ChatFont.fromWire(currentStyle?.font)
    }

    private var currentFrame: ChatFrame {
        ChatFrame.fromWire(currentStyle?.frame)
    }

    private var hasO4bReward: Bool {
        let meMember = app.members.first(where: { $0.id == app.myMemberID })
        return meMember?.o4b == true || app.inventory.badges.contains(where: { $0.id == "o4b" })
    }

    private var hasWerewolfReward: Bool {
        let meMember = app.members.first(where: { $0.id == app.myMemberID })
        return meMember?.werewolf == true || app.inventory.badges.contains(where: { $0.id == "werewolf" })
    }

    private var hasO4bCrate: Bool {
        !hasO4bReward && app.inventory.crates.contains(where: { $0.rewardId == "o4b" && !$0.isOpened })
    }

    private var hasWerewolfCrate: Bool {
        !hasWerewolfReward && app.inventory.crates.contains(where: { $0.rewardId == "werewolf" && !$0.isOpened })
    }

    private func patchStyle(_ mutate: (inout ChatStyle) -> Void) {
        var next = currentStyle ?? ChatStyle()
        mutate(&next)
        let cleaned = RooftopChatStyleEngine.cleanChatStyle(next)
        app.updateChatStyle(color: nil, style: cleaned, clearStyle: cleaned == nil)
    }

    public var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    previewCard
                    presetsSection
                    mainColorSection
                    formatsSection
                    effectsSection
                    if currentMode.needsColor2 {
                        secondColorSection
                    }
                    fontsSection
                    framesSection
                    Divider().overlay(palette.border)
                    readerViewSection
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 12)
            }
            .background(palette.bg)
            .navigationTitle(isFrench ? "Style d'écriture" : "Writing style")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    if RooftopChatStyleEngine.hasExpressiveStyle(currentStyle) {
                        Button(isFrench ? "Réinitialiser" : "Reset") {
                            app.updateChatStyle(color: nil, style: nil, clearStyle: true)
                        }
                        .foregroundColor(palette.accent)
                    }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(isFrench ? "OK" : "Done") { dismiss() }
                }
            }
        }
        .presentationDetents([.medium, .large])
    }

    // 1) Live WYSIWYG Preview rendered by the canonical RooftopMessageTextView
    private var previewCard: some View {
        let trimmedDraft = sampleDraft.trimmingCharacters(in: .whitespacesAndNewlines)
        let sample = trimmedDraft.isEmpty
            ? (isFrench ? "On tient la ligne ! *regarde* (( hrp ))" : "Hold the line! *looks* (( ooc ))")
            : String(trimmedDraft.prefix(120))
        let displayName = (currentProfile.name?.isEmpty == false ? currentProfile.name! : nil)
            ?? (app.myDisplayName.isEmpty ? "Rooftop" : app.myDisplayName)
        let previewPersona = MessagePersona(
            id: currentProfile.id ?? RooftopChatStyleEngine.defaultProfileID,
            name: displayName,
            color: currentColor,
            style: currentStyle
        )
        let surfaces = RooftopMessageTextView.chatSurfaces(for: palette)
        let adaptedNameHex = RooftopChatStyleEngine.adaptTextColor(currentColor, isLight: palette.isLight, surfaces: surfaces)
        let authorColor = Color(hexString: adaptedNameHex) ?? palette.textPrimary

        return VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 6) {
                Text(displayName)
                    .font(.ui(.subheadline, .semibold))
                    .foregroundColor(authorColor)
                Text("21:42")
                    .font(.ui(.caption2))
                    .foregroundColor(palette.textMuted)
            }
            RooftopMessageTextView(
                raw: sample,
                persona: previewPersona,
                styleView: .full,
                fontScale: app.fontScale,
                isFrench: isFrench
            )
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(12)
        .background(palette.surface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(palette.border, lineWidth: 1))
    }

    // 2) 1-click Quick Styles (9 presets, reward lock aware)
    private var presetsSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            sectionHeader(isFrench ? "STYLES RAPIDES" : "QUICK STYLES")
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    ForEach(RooftopChatStyleEngine.stylePresets.filter { preset in
                        if preset.rewardGame == "out-4-blood" { return hasO4bReward || hasO4bCrate }
                        if preset.rewardGame == "werewolf" { return hasWerewolfReward || hasWerewolfCrate }
                        return true
                    }) { preset in
                        let locked = (preset.rewardGame == "out-4-blood" && !hasO4bReward)
                            || (preset.rewardGame == "werewolf" && !hasWerewolfReward)
                        let presetClean = RooftopChatStyleEngine.cleanChatStyle(preset.style)
                        let sameStyle = currentStyle == presetClean
                        let sameColor = preset.color == nil || currentColor.caseInsensitiveCompare(preset.color ?? "") == .orderedSame
                        let active = !locked && sameStyle && sameColor

                        Button {
                            if locked {
                                let gameName = preset.rewardGame == "werewolf" ? "Werewolf" : "Out 4 Blood"
                                let msg = isFrench
                                    ? "Ouvre ton coffre \(gameName) dans Inventaire & Loots pour activer ce style."
                                    : "Open your \(gameName) crate in Loot & Inventory to equip this style."
                                app.showToast(msg)
                            } else {
                                app.updateChatStyle(color: preset.color, style: presetClean, clearStyle: presetClean == nil)
                            }
                        } label: {
                            HStack(spacing: 6) {
                                if locked {
                                    Image(systemName: "lock.fill")
                                        .font(.icon(size: 10))
                                        .foregroundColor(palette.textMuted)
                                } else {
                                    Circle()
                                        .fill(Color(hexString: preset.color ?? currentColor) ?? palette.accent)
                                        .frame(width: 8, height: 8)
                                }
                                Text(isFrench ? preset.fr : preset.en)
                                    .font(.ui(.caption, active ? .semibold : .medium))
                                    .foregroundColor(locked ? palette.textMuted : (active ? palette.textPrimary : palette.textSecondary))
                            }
                            .padding(.horizontal, 12)
                            .padding(.vertical, 7)
                            .background(active ? palette.accentSoft : palette.surfaceElevated, in: Capsule())
                            .overlay(Capsule().stroke(active ? palette.accent : palette.border, lineWidth: active ? 1.5 : 1))
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
        }
    }

    // 3) Main Color (12 canonical swatches)
    private var mainColorSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            sectionHeader(isFrench ? "COULEUR PRINCIPALE" : "MAIN COLOR")
            swatchGrid(selectedHex: currentColor) { hex in
                app.updateChatStyle(color: hex, style: nil, clearStyle: false)
            }
        }
    }

    // 4) Formats (B / I / U / S)
    private var formatsSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            sectionHeader(isFrench ? "FORMAT" : "FORMAT")
            HStack(spacing: 8) {
                formatButton(label: isFrench ? "G" : "B", active: currentStyle?.bold == true, bold: true) {
                    patchStyle { $0.bold = ($0.bold == true) ? nil : true }
                }
                formatButton(label: "I", active: currentStyle?.italic == true, italic: true) {
                    patchStyle { $0.italic = ($0.italic == true) ? nil : true }
                }
                formatButton(label: isFrench ? "S" : "U", active: currentStyle?.underline == true, underline: true) {
                    patchStyle { $0.underline = ($0.underline == true) ? nil : true }
                }
                formatButton(label: isFrench ? "B" : "S", active: currentStyle?.strike == true, strike: true) {
                    patchStyle { $0.strike = ($0.strike == true) ? nil : true }
                }
            }
        }
    }

    // 5) Text Color Modes
    private var effectsSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            sectionHeader(isFrench ? "EFFET SUR LE TEXTE" : "TEXT EFFECT")
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 95), spacing: 6)], spacing: 6) {
                ForEach(ChatColorMode.allCases) { mode in
                    let active = currentMode == mode
                    Button {
                        patchStyle { st in
                            st.mode = (mode == .plain) ? nil : mode.rawValue
                            if mode.needsColor2 && st.color2 == nil {
                                st.color2 = RooftopChatStyleEngine.defaultSecondaryColor(currentColor)
                            }
                        }
                    } label: {
                        Text(isFrench ? mode.labelFr : mode.labelEn)
                            .font(.ui(.caption, active ? .semibold : .medium))
                            .foregroundColor(active ? palette.textPrimary : palette.textSecondary)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 8)
                            .background(active ? palette.accentSoft : palette.surfaceElevated, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                            .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(active ? palette.accent : palette.border, lineWidth: 1))
                    }
                    .buttonStyle(.plain)
                }
            }
        }
    }

    // 6) Secondary Color (conditional)
    private var secondColorSection: some View {
        let curC2 = RooftopChatStyleEngine.cleanHex(currentStyle?.color2)
            ?? RooftopChatStyleEngine.defaultSecondaryColor(currentColor)
        return VStack(alignment: .leading, spacing: 8) {
            sectionHeader(isFrench ? "COULEUR 2" : "SECOND COLOR")
            swatchGrid(selectedHex: curC2) { hex in
                patchStyle { $0.color2 = hex }
            }
        }
    }

    // 7) Fonts (5 canonical fonts)
    private var fontsSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            sectionHeader(isFrench ? "POLICE" : "FONT")
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 92), spacing: 6)], spacing: 6) {
                ForEach(ChatFont.allCases) { font in
                    let active = currentFont == font
                    Button {
                        patchStyle { $0.font = (font == .modern) ? nil : font.rawValue }
                    } label: {
                        Text(isFrench ? font.labelFr : font.labelEn)
                            .font(RooftopMessageTextView.font(for: font, size: 13, bold: active, italic: false))
                            .fontWidth(font == .impact ? .condensed : .standard)
                            .foregroundColor(active ? palette.textPrimary : palette.textSecondary)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 8)
                            .background(active ? palette.accentSoft : palette.surfaceElevated, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                            .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(active ? palette.accent : palette.border, lineWidth: 1))
                    }
                    .buttonStyle(.plain)
                }
            }
        }
    }

    // 8) Inline Frames (7 canonical frames)
    private var framesSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            sectionHeader(isFrench ? "DÉCORATION INLINE" : "INLINE DECORATION")
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 84), spacing: 6)], spacing: 6) {
                ForEach(ChatFrame.allCases) { frame in
                    let active = currentFrame == frame
                    Button {
                        patchStyle { $0.frame = (frame == .none) ? nil : frame.rawValue }
                    } label: {
                        Text(isFrench ? frame.labelFr : frame.labelEn)
                            .font(.ui(.caption, active ? .semibold : .medium))
                            .foregroundColor(active ? palette.textPrimary : palette.textSecondary)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 8)
                            .background(active ? palette.accentSoft : palette.surfaceElevated, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                            .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(active ? palette.accent : palette.border, lineWidth: 1))
                    }
                    .buttonStyle(.plain)
                }
            }
        }
    }

    // 9) Reader Comfort View (Full / Subtle / Sober)
    private var readerViewSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            sectionHeader(isFrench ? "STYLES DES AUTRES (LECTURE SEULE)" : "OTHERS' STYLES (YOUR VIEW)")
            Picker(
                isFrench ? "Styles des autres" : "Others' styles",
                selection: Binding(
                    get: { app.chatStyleView },
                    set: { app.updateChatStyleView($0) }
                )
            ) {
                ForEach(ChatStyleView.allCases) { view in
                    Text(isFrench ? view.labelFr : view.labelEn).tag(view)
                }
            }
            .pickerStyle(.segmented)
            Text(isFrench
                 ? "Sobre masque les couleurs, polices et cadres des autres."
                 : "Sober hides others' colors, fonts, and frames.")
                .font(.ui(.caption2))
                .foregroundColor(palette.textMuted)
        }
    }

    private func sectionHeader(_ title: String) -> some View {
        Text(title)
            .font(.ui(size: 11, weight: .semibold))
            .tracking(0.5)
            .foregroundColor(palette.textMuted)
    }

    private func swatchGrid(selectedHex: String, onPick: @escaping (String) -> Void) -> some View {
        let cols = Array(repeating: GridItem(.flexible(), spacing: 8), count: 6)
        return LazyVGrid(columns: cols, spacing: 8) {
            ForEach(RooftopChatStyleEngine.quickColors, id: \.self) { hex in
                let selected = selectedHex.caseInsensitiveCompare(hex) == .orderedSame
                Button {
                    onPick(hex)
                } label: {
                    ZStack {
                        RoundedRectangle(cornerRadius: 8, style: .continuous)
                            .fill(Color(hexString: hex) ?? palette.accent)
                            .frame(height: 28)
                            .overlay(
                                RoundedRectangle(cornerRadius: 8, style: .continuous)
                                    .stroke(selected ? palette.textPrimary : Color.white.opacity(0.15), lineWidth: selected ? 2 : 1)
                            )
                        if selected {
                            Image(systemName: "checkmark")
                                .font(.icon(size: 11, weight: .bold))
                                .foregroundColor(.white)
                        }
                    }
                }
                .buttonStyle(.plain)
            }
        }
    }

    private func formatButton(
        label: String,
        active: Bool,
        bold: Bool = false,
        italic: Bool = false,
        underline: Bool = false,
        strike: Bool = false,
        action: @escaping () -> Void
    ) -> some View {
        var font: Font = .system(size: 14, weight: bold ? .heavy : .semibold)
        if italic { font = font.italic() }
        return Button(action: action) {
            Text(label)
                .font(font)
                .underline(underline)
                .strikethrough(strike)
                .foregroundColor(active ? palette.textPrimary : palette.textSecondary)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 8)
                .background(active ? palette.accentSoft : palette.surfaceElevated, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(active ? palette.accent : palette.border, lineWidth: 1))
        }
        .buttonStyle(.plain)
    }
}
