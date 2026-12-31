import SwiftUI

/// Writing Style v2 mobile bottom sheet (iOS SwiftUI):
/// - Sticky live WYSIWYG preview pinned at top (never scrolls off-screen)
/// - 4 thumb-friendly tabs (Couleurs / Signes / Texte / Styles) with >= 44pt targets
/// - Decoupled 1..3 colors + free rainbow hue bar + 3 clean rhythms (Uni / Dégradé / Par mot)
/// - Custom 1-symbol prefix/suffix with auto-mirror + 16 clean typographic symbols + palette sign color
/// - Non-destructive Pause toggle + Undo + collapsible header Reader View
public struct ChatStyleSheetView: View {
    public let sampleDraft: String

    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette
    @Environment(\.dismiss) private var dismiss

    @State private var activeTab: Int = 0
    @State private var activeColorSlot: Int = 0
    @State private var autoMirror: Bool = true
    @State private var signSide: Int = 0
    @State private var readerOpen: Bool = false
    @State private var undoStack: [ChatStyle?] = []

    public init(sampleDraft: String = "") {
        self.sampleDraft = sampleDraft
    }

    private var isFrench: Bool { app.lang == .fr }
    private var currentProfile: UserProfile { app.activeUserProfile() }
    private var currentStyle: ChatStyle? { RooftopChatStyleEngine.cleanChatStyle(currentProfile.style ?? app.myStyle) }
    private var currentColor: String { RooftopChatStyleEngine.bannerColor(currentProfile.color ?? app.myProfileColor) }
    private var stylePalette: [String] { RooftopChatStyleEngine.resolveStylePalette(currentStyle, primaryHex: currentColor) }
    private var currentMode: ChatColorMode { ChatColorMode.fromWire(currentStyle?.mode) }
    private var currentFont: ChatFont { ChatFont.fromWire(currentStyle?.font) }
    private var isPaused: Bool { currentStyle?.paused == true }
    private var hasSaved: Bool { RooftopChatStyleEngine.hasSavedStyle(currentStyle) }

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

    private func commitStyle(_ nextRaw: ChatStyle?) {
        undoStack.append(currentStyle)
        if undoStack.count > 20 { undoStack.removeFirst() }
        let cleaned = RooftopChatStyleEngine.cleanChatStyle(nextRaw)
        app.updateChatStyle(color: nil, style: cleaned, clearStyle: cleaned == nil)
    }

    private func patchStyle(_ mutate: (inout ChatStyle) -> Void) {
        var next = currentStyle ?? ChatStyle()
        mutate(&next)
        commitStyle(next)
    }

    public var body: some View {
        NavigationStack {
            VStack(spacing: 10) {
                if readerOpen {
                    readerViewBar
                        .padding(.horizontal, 16)
                }

                // Pinned Sticky Preview (NEVER scrolls off-screen!)
                previewCard
                    .padding(.horizontal, 16)

                // 4 Thumb-Friendly Tabs
                tabBar
                    .padding(.horizontal, 16)

                ScrollView {
                    VStack(alignment: .leading, spacing: 14) {
                        switch activeTab {
                        case 1: signsTab
                        case 2: textTab
                        case 3: stylesTab
                        default: colorsTab
                        }
                    }
                    .padding(.horizontal, 16)
                    .padding(.bottom, 20)
                }
                .id(activeTab)
            }
            .padding(.top, 8)
            .background(palette.bg)
            .navigationTitle(isFrench ? "Style d'écriture" : "Writing style")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItemGroup(placement: .cancellationAction) {
                    if !undoStack.isEmpty {
                        Button("↶") {
                            let prev = undoStack.removeLast()
                            app.updateChatStyle(color: nil, style: prev, clearStyle: prev == nil)
                        }
                    }
                    Button {
                        readerOpen.toggle()
                    } label: {
                        Image(systemName: "eye")
                            .foregroundColor(readerOpen ? palette.accent : palette.textSecondary)
                    }
                    if hasSaved {
                        Button(isPaused ? (isFrench ? "Reprendre" : "Resume") : "Pause") {
                            patchStyle { $0.paused = ($0.paused == true) ? nil : true }
                        }
                        .foregroundColor(isPaused ? palette.accent : palette.textSecondary)
                    }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(isFrench ? "OK" : "Done") { dismiss() }
                }
            }
        }
        .presentationDetents([.large])
    }

    private var previewCard: some View {
        let trimmedDraft = sampleDraft.trimmingCharacters(in: .whitespacesAndNewlines)
        let sample = trimmedDraft.isEmpty
            ? (isFrench ? "On lance une game ce soir ?" : "Ready for a match tonight?")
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
            HStack {
                HStack(spacing: 6) {
                    Text(displayName)
                        .font(.ui(.subheadline, .semibold))
                        .foregroundColor(authorColor)
                    Text("21:42")
                        .font(.ui(.caption2))
                        .foregroundColor(palette.textMuted)
                }
                Spacer()
                Text(isPaused
                     ? (isFrench ? "En pause" : "Paused")
                     : (isFrench ? "Bannière intacte" : "Banner untouched"))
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

    private var tabBar: some View {
        let labels = isFrench ? ["Couleurs", "Signes", "Texte", "Styles"] : ["Colors", "Signs", "Text", "Styles"]
        return HStack(spacing: 3) {
            ForEach(0..<4, id: \.self) { idx in
                let on = activeTab == idx
                Button { activeTab = idx } label: {
                    Text(labels[idx])
                        .font(.ui(.caption, on ? .semibold : .medium))
                        .foregroundColor(on ? palette.textPrimary : palette.textMuted)
                        .frame(maxWidth: .infinity)
                        .frame(height: 40)
                        .background(on ? palette.surfaceElevated : Color.clear, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                        .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(on ? palette.accent : Color.clear, lineWidth: 1))
                }
                .buttonStyle(.plain)
            }
        }
        .padding(3)
        .background(palette.surface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(palette.border, lineWidth: 1))
    }

    private var colorsTab: some View {
        let slotIdx = min(activeColorSlot, max(0, stylePalette.count - 1))
        let activeHex = stylePalette[slotIdx]
        return VStack(alignment: .leading, spacing: 12) {
            sectionHeader(isFrench ? "TES COULEURS D'ÉCRITURE (1 À 3)" : "WRITING COLORS (1 TO 3)")
            HStack(spacing: 6) {
                ForEach(Array(stylePalette.enumerated()), id: \.offset) { idx, hex in
                    let on = idx == slotIdx
                    HStack(spacing: 6) {
                        RoundedRectangle(cornerRadius: 4, style: .continuous)
                            .fill(Color(hexString: hex) ?? palette.accent)
                            .frame(width: 18, height: 18)
                        Text("C\(idx + 1)")
                            .font(.ui(.caption, .semibold))
                            .foregroundColor(palette.textPrimary)
                        if stylePalette.count > 1 {
                            Spacer(minLength: 2)
                            Button("×") {
                                patchStyle { st in
                                    var pal = RooftopChatStyleEngine.resolveStylePalette(st, primaryHex: currentColor)
                                    if idx < pal.count && pal.count > 1 { pal.remove(at: idx) }
                                    activeColorSlot = min(activeColorSlot, max(0, pal.count - 1))
                                    st.colors = pal
                                    st.color2 = nil
                                    if pal.count == 1 && (st.mode == "gradient" || st.mode == "alt_word" || st.mode == "alt_char") {
                                        st.mode = "solid"
                                    }
                                }
                            }
                            .buttonStyle(.plain)
                            .foregroundColor(palette.textSecondary)
                        }
                    }
                    .padding(.horizontal, 8)
                    .frame(maxWidth: .infinity)
                    .frame(height: 44)
                    .background(on ? palette.surfaceHighlight : palette.surfaceElevated, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(on ? palette.textPrimary : palette.border, lineWidth: on ? 1.5 : 1))
                    .onTapGesture { activeColorSlot = idx }
                }
                if stylePalette.count < RooftopChatStyleEngine.styleMaxColors {
                    Button {
                        patchStyle { st in
                            var pal = RooftopChatStyleEngine.resolveStylePalette(st, primaryHex: currentColor)
                            let pool = ["#34E58C", "#38BDF8", "#9E92FF", "#F6D277", "#EC4899"]
                            let pick = pool.first(where: { c in !pal.contains(where: { $0.caseInsensitiveCompare(c) == .orderedSame }) }) ?? "#F6D277"
                            pal.append(pick)
                            activeColorSlot = pal.count - 1
                            st.colors = pal
                            st.color2 = nil
                            st.paused = nil
                            if st.mode == nil || st.mode == "plain" || st.mode == "solid" { st.mode = "gradient" }
                        }
                    } label: {
                        Text(isFrench ? "+ Couleur" : "+ Color")
                            .font(.ui(.caption, .semibold))
                            .foregroundColor(palette.textSecondary)
                            .padding(.horizontal, 10)
                            .frame(height: 44)
                            .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(palette.border, style: StrokeStyle(lineWidth: 1, dash: [4])))
                    }
                    .buttonStyle(.plain)
                }
                if stylePalette.count > 1 {
                    Button("⇄") {
                        patchStyle { st in
                            var pal = RooftopChatStyleEngine.resolveStylePalette(st, primaryHex: currentColor)
                            if pal.count > 1 { pal.append(pal.removeFirst()) }
                            st.colors = pal
                            st.color2 = nil
                        }
                    }
                    .buttonStyle(.plain)
                    .frame(width: 44, height: 44)
                    .background(palette.surfaceElevated, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(palette.border, lineWidth: 1))
                }
            }

            swatchGrid(selectedHex: activeHex) { hex in
                patchStyle { st in
                    var pal = RooftopChatStyleEngine.resolveStylePalette(st, primaryHex: currentColor)
                    pal[min(slotIdx, pal.count - 1)] = hex
                    st.colors = pal
                    st.color2 = nil
                    st.paused = nil
                    if st.mode == nil || st.mode == "plain" { st.mode = "solid" }
                }
            }

            // Free rainbow hue bar
            GeometryReader { geo in
                let rainbow = Gradient(colors: (0...12).compactMap { Color(hexString: RooftopChatStyleEngine.hueColor(Double($0) / 12)) })
                Capsule()
                    .fill(LinearGradient(gradient: rainbow, startPoint: .leading, endPoint: .trailing))
                    .overlay(Capsule().stroke(Color.white.opacity(0.2), lineWidth: 1))
                    .gesture(
                        DragGesture(minimumDistance: 0)
                            .onEnded { val in
                                let frac = max(0, min(1, Double(val.location.x / max(1, geo.size.width))))
                                let hex = RooftopChatStyleEngine.hueColor(frac)
                                patchStyle { st in
                                    var pal = RooftopChatStyleEngine.resolveStylePalette(st, primaryHex: currentColor)
                                    pal[min(slotIdx, pal.count - 1)] = hex
                                    st.colors = pal
                                    st.color2 = nil
                                    st.paused = nil
                                    if st.mode == nil || st.mode == "plain" { st.mode = "solid" }
                                }
                            }
                    )
            }
            .frame(height: 24)

            sectionHeader(isFrench ? "RENDU COULEUR" : "COLOR STYLE")
            HStack(spacing: 8) {
                ForEach(ChatColorMode.editorModes) { mode in
                    let active = currentMode == mode
                    let lbl: String = {
                        switch mode {
                        case .solid: return isFrench ? "Uni" : "Solid"
                        case .gradient: return isFrench ? "Dégradé" : "Gradient"
                        case .altWord: return isFrench ? "Par mot" : "By word"
                        default: return isFrench ? mode.labelFr : mode.labelEn
                        }
                    }()
                    Button {
                        patchStyle { st in
                            var pal = RooftopChatStyleEngine.resolveStylePalette(st, primaryHex: currentColor)
                            if mode != .solid && pal.count < 2 {
                                pal.append(RooftopChatStyleEngine.defaultSecondaryColor(pal[0]))
                            }
                            st.colors = pal
                            st.color2 = nil
                            st.mode = mode.rawValue
                            st.paused = nil
                        }
                    } label: {
                        Text(lbl)
                            .font(.ui(.caption, .semibold))
                            .foregroundColor(active ? palette.textPrimary : palette.textSecondary)
                            .frame(maxWidth: .infinity)
                            .frame(height: 44)
                            .background(active ? palette.accentSoft : palette.surfaceElevated, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                            .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(active ? palette.accent : palette.border, lineWidth: 1))
                    }
                    .buttonStyle(.plain)
                }
            }
        }
    }

    private var signsTab: some View {
        VStack(alignment: .leading, spacing: 12) {
            sectionHeader(isFrench ? "TES PROPRES SIGNES (1 PAR CÔTÉ · 1× PAR BLOC)" : "YOUR OWN SIGNS (1 PER SIDE · ONCE PER GROUP)")
            HStack(spacing: 8) {
                signInput(title: isFrench ? "Devant" : "Before", side: 0, text: currentStyle?.prefix ?? "") { raw in
                    let clean = RooftopChatStyleEngine.cleanStyleSign(raw)
                    patchStyle { st in
                        st.frame = nil
                        st.paused = nil
                        st.prefix = clean
                        if autoMirror { st.suffix = clean.map { RooftopChatStyleEngine.mirrorStyleSign($0) } }
                    }
                }
                Text(isFrench ? "texte" : "text")
                    .font(.ui(.caption))
                    .foregroundColor(palette.textMuted)
                signInput(title: isFrench ? "Derrière" : "After", side: 1, text: currentStyle?.suffix ?? "") { raw in
                    autoMirror = false
                    let clean = RooftopChatStyleEngine.cleanStyleSign(raw)
                    patchStyle { st in st.frame = nil; st.paused = nil; st.suffix = clean }
                }
            }

            Toggle(isFrench ? "Miroir auto (« → » · ✦ → ✦)" : "Auto-mirror (« → » · ✦ → ✦)", isOn: Binding(
                get: { autoMirror },
                set: { on in
                    autoMirror = on
                    if on, let pre = currentStyle?.prefix, !pre.isEmpty {
                        patchStyle { $0.suffix = RooftopChatStyleEngine.mirrorStyleSign(pre) }
                    }
                }
            ))
            .font(.ui(.caption))
            .tint(palette.accent)
            .padding(.horizontal, 12)
            .padding(.vertical, 6)
            .background(palette.surface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(palette.border, lineWidth: 1))

            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 6), count: 8), spacing: 6) {
                ForEach(RooftopChatStyleEngine.signSymbols, id: \.self) { sym in
                    let on = currentStyle?.prefix == sym || currentStyle?.suffix == sym
                    Button {
                        patchStyle { st in
                            st.frame = nil
                            st.paused = nil
                            if autoMirror {
                                st.prefix = sym
                                st.suffix = RooftopChatStyleEngine.mirrorStyleSign(sym)
                            } else if signSide == 1 {
                                st.suffix = sym
                            } else {
                                st.prefix = sym
                            }
                        }
                    } label: {
                        Text(sym)
                            .font(.system(size: 16))
                            .foregroundColor(palette.textPrimary)
                            .frame(maxWidth: .infinity)
                            .frame(height: 42)
                            .background(on ? palette.accentSoft : palette.surfaceElevated, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                            .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(on ? palette.accent : palette.border, lineWidth: 1))
                    }
                    .buttonStyle(.plain)
                }
            }

            sectionHeader(isFrench ? "COULEUR DES SIGNES" : "SIGN COLOR")
            HStack(spacing: 6) {
                Button("Auto") { patchStyle { $0.signColor = nil } }
                    .buttonStyle(.plain)
                    .font(.ui(.caption, .semibold))
                    .foregroundColor(palette.textPrimary)
                    .padding(.horizontal, 10)
                    .frame(height: 36)
                    .background(currentStyle?.signColor == nil ? palette.accentSoft : palette.surfaceElevated, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(currentStyle?.signColor == nil ? palette.accent : palette.border, lineWidth: 1))
                ForEach(Array(stylePalette.enumerated()), id: \.offset) { idx, hex in
                    let on = currentStyle?.signColor == idx
                    Button { patchStyle { $0.signColor = idx } } label: {
                        HStack(spacing: 4) {
                            RoundedRectangle(cornerRadius: 4).fill(Color(hexString: hex) ?? palette.accent).frame(width: 10, height: 10)
                            Text("C\(idx + 1)").font(.ui(.caption, .semibold)).foregroundColor(palette.textPrimary)
                        }
                        .padding(.horizontal, 9)
                        .frame(height: 36)
                        .background(on ? palette.accentSoft : palette.surfaceElevated, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                        .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(on ? palette.accent : palette.border, lineWidth: 1))
                    }
                    .buttonStyle(.plain)
                }
                Spacer()
                Button(isFrench ? "Aucun" : "None") {
                    patchStyle { $0.prefix = nil; $0.suffix = nil; $0.frame = nil }
                }
                .buttonStyle(.plain)
                .font(.ui(.caption, .medium))
                .foregroundColor(palette.textSecondary)
                .padding(.horizontal, 10)
                .frame(height: 36)
                .background(palette.surfaceElevated, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
            }
        }
    }

    private var textTab: some View {
        VStack(alignment: .leading, spacing: 12) {
            sectionHeader(isFrench ? "POLICE D'ÉCRITURE (4 VOIX LISIBLES)" : "FONT (4 READABLE VOICES)")
            LazyVGrid(columns: [GridItem(.flexible(), spacing: 8), GridItem(.flexible(), spacing: 8)], spacing: 8) {
                ForEach(ChatFont.editorFonts) { font in
                    let active = currentFont == font
                    Button {
                        patchStyle { $0.font = (font == .modern) ? nil : font.rawValue; $0.paused = nil }
                    } label: {
                        HStack {
                            Text(isFrench ? font.labelFr : font.labelEn)
                                .font(RooftopMessageTextView.font(for: font, size: 14, bold: active, italic: false))
                                .foregroundColor(active ? palette.textPrimary : palette.textSecondary)
                            Spacer()
                            Text("Aa")
                                .font(RooftopMessageTextView.font(for: font, size: 12, bold: false, italic: false))
                                .foregroundColor(palette.textMuted)
                        }
                        .padding(.horizontal, 12)
                        .frame(height: 48)
                        .background(active ? palette.accentSoft : palette.surfaceElevated, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                        .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(active ? palette.accent : palette.border, lineWidth: 1))
                    }
                    .buttonStyle(.plain)
                }
            }

            sectionHeader(isFrench ? "FORMAT PERMANENT" : "PERMANENT FORMAT")
            HStack(spacing: 8) {
                formatButton(label: isFrench ? "Gras" : "Bold", active: currentStyle?.bold == true, bold: true) {
                    patchStyle { $0.bold = ($0.bold == true) ? nil : true; $0.paused = nil }
                }
                formatButton(label: isFrench ? "Italique" : "Italic", active: currentStyle?.italic == true, italic: true) {
                    patchStyle { $0.italic = ($0.italic == true) ? nil : true; $0.paused = nil }
                }
            }
            Text(isFrench
                 ? "Souligné et barré restent ponctuels dans un message."
                 : "Underline and strike stay per-message in Markdown.")
                .font(.ui(.caption2))
                .foregroundColor(palette.textMuted)
        }
    }

    private var stylesTab: some View {
        VStack(alignment: .leading, spacing: 12) {
            Button {
                let base = Double.random(in: 0..<1)
                let count = Bool.random() ? 3 : 2
                let spread = Double.random(in: 0.11...0.21)
                let cols = (0..<count).map { i in RooftopChatStyleEngine.hueColor((base + Double(i) * spread).truncatingRemainder(dividingBy: 1.0)) }
                let mode = Double.random(in: 0..<1) > 0.35 ? "gradient" : "alt_word"
                patchStyle { $0.colors = cols; $0.color2 = nil; $0.mode = mode; $0.paused = nil }
            } label: {
                Text(isFrench ? "Remix harmonieux (garde tes signes)" : "Harmonious remix (keeps signs)")
                    .font(.ui(.subheadline, .semibold))
                    .foregroundColor(palette.textPrimary)
                    .frame(maxWidth: .infinity)
                    .frame(height: 44)
                    .background(palette.accentSoft, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(palette.accent, lineWidth: 1))
            }
            .buttonStyle(.plain)

            sectionHeader(isFrench ? "INSPIRATIONS (BANNIÈRE INTACTE)" : "INSPIRATIONS (BANNER UNTOUCHED)")
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 112), spacing: 8)], spacing: 8) {
                ForEach(RooftopChatStyleEngine.stylePresets.filter { preset in
                    if preset.id == "altchar" || preset.id == "pill" { return false }
                    if preset.rewardGame == "out-4-blood" { return hasO4bReward || hasO4bCrate }
                    if preset.rewardGame == "werewolf" { return hasWerewolfReward || hasWerewolfCrate }
                    return true
                }) { preset in
                    let locked = (preset.rewardGame == "out-4-blood" && !hasO4bReward)
                        || (preset.rewardGame == "werewolf" && !hasWerewolfReward)
                    Button {
                        if locked {
                            let gameName = preset.rewardGame == "werewolf" ? "Werewolf" : "Out 4 Blood"
                            let msg = isFrench
                                ? "Ouvre ton coffre \(gameName) dans Inventaire & Loots pour activer ce style."
                                : "Open your \(gameName) crate in Loot & Inventory to equip this style."
                            app.showToast(msg)
                        } else if preset.id == "clean" {
                            commitStyle(nil)
                        } else {
                            var st = preset.style ?? ChatStyle()
                            let cols = [preset.color, st.color2].compactMap { $0 }
                            st.colors = cols.isEmpty ? nil : cols
                            st.color2 = nil
                            let fr = ChatFrame.fromWire(st.frame)
                            st.prefix = RooftopChatStyleEngine.cleanStyleSign(fr.open)
                            st.suffix = RooftopChatStyleEngine.cleanStyleSign(fr.close)
                            st.frame = nil
                            st.underline = nil
                            st.strike = nil
                            st.paused = nil
                            commitStyle(st)
                        }
                    } label: {
                        HStack(spacing: 6) {
                            Circle()
                                .fill(Color(hexString: preset.color ?? currentColor) ?? palette.accent)
                                .frame(width: 8, height: 8)
                            Text(isFrench ? preset.fr : preset.en)
                                .font(.ui(.caption, .medium))
                                .foregroundColor(locked ? palette.textMuted : palette.textPrimary)
                        }
                        .frame(maxWidth: .infinity)
                        .frame(height: 38)
                        .background(palette.surfaceElevated, in: Capsule())
                        .overlay(Capsule().stroke(palette.border, lineWidth: 1))
                    }
                    .buttonStyle(.plain)
                }
            }
        }
    }

    private var readerViewBar: some View {
        VStack(alignment: .leading, spacing: 6) {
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
        }
        .padding(10)
        .background(palette.surface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(palette.accent.opacity(0.45), lineWidth: 1))
    }

    private func signInput(title: String, side: Int, text: String, onChange: @escaping (String) -> Void) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).font(.ui(.caption2, .semibold)).foregroundColor(palette.textMuted)
            TextField("✦", text: Binding(get: { text }, set: { signSide = side; onChange($0) }))
                .multilineTextAlignment(.center)
                .font(.system(size: 17, weight: .semibold))
                .foregroundColor(palette.textPrimary)
                .frame(height: 44)
                .background(palette.surface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke((!autoMirror && signSide == side) ? palette.accent : palette.border, lineWidth: 1.5))
        }
        .frame(maxWidth: .infinity)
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
                Button { onPick(hex) } label: {
                    ZStack {
                        RoundedRectangle(cornerRadius: 8, style: .continuous)
                            .fill(Color(hexString: hex) ?? palette.accent)
                            .frame(height: 36)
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

    private func formatButton(label: String, active: Bool, bold: Bool = false, italic: Bool = false, action: @escaping () -> Void) -> some View {
        var font: Font = .system(size: 14, weight: bold ? .heavy : .semibold)
        if italic { font = font.italic() }
        return Button(action: action) {
            Text(label)
                .font(font)
                .foregroundColor(active ? palette.textPrimary : palette.textSecondary)
                .frame(maxWidth: .infinity)
                .frame(height: 44)
                .background(active ? palette.accentSoft : palette.surfaceElevated, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(active ? palette.accent : palette.border, lineWidth: 1))
        }
        .buttonStyle(.plain)
    }
}
