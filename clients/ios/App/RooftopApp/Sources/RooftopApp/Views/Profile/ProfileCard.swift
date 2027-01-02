import PhotosUI
import SwiftUI

extension View {
    @ViewBuilder
    func profileHeader(_ file: String?, fallbackHeight: CGFloat) -> some View {
        if let file {
            self.aspectRatio(3, contentMode: .fit)
                .overlay { ProfileCover(file: file) }
                .clipped()
        } else {
            self.frame(height: fallbackHeight)
        }
    }
}

private struct ProfileCover: View {
    let file: String?

    var body: some View {
        if let file, file.utf8.count == 32, file.allSatisfy({ $0.isHexDigit }),
           let url = RooftopConfig.fileURL(fileID: file, serverBase: nil, isHome: true) {
            CachedAsyncImage(url: url, maxPixelSize: 1200) { $0.resizable().scaledToFill() } placeholder: { Color.clear }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .clipped()
                .accessibilityHidden(true)
        }
    }
}

/// One's card, changed where it shows: the photo and the colour, the name, the message. No window of its own.
/// The same steps as on the web, the desktop and Android.
struct ProfileCard: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette

    private enum Open: Equatable { case nothing, photo, crop, name, mood }

    @State private var open = Open.nothing
    @State private var picked: PhotosPickerItem?
    @State private var pickingBanner = false
    @State private var picture: UIImage?
    @State private var text = ""
    @State private var busy = false
    @State private var error: String?
    /// The colour under the finger on the bar, not kept yet.
    @State private var tried: String?
    @FocusState private var writing: Bool

    private var color: String { tried ?? RooftopChatStyleEngine.bannerColor(app.myProfileColor ?? app.myColor) }

    var body: some View {
        Section {
            head
                .listRowInsets(EdgeInsets())
                .alignmentGuide(.listRowSeparatorLeading) { _ in 16 }
                .onChange(of: picked) { item in
                    guard let item else { return }
                    picked = nil
                    Task { await read(item) }
                }
            switch open {
            case .photo:
                ProfilePhotoPanel(picked: $picked, pickingBanner: $pickingBanner, tried: $tried, color: color) { open = .nothing }
                    .padding(.vertical, 6)
            case .crop:
                if let picture {
                    PhotoCropView(picture: picture, banner: pickingBanner, close: { open = .photo }) {
                        PhotosPicker(selection: $picked, matching: .images) {
                            ProfileButton.Face(label: app.l10n.t("Autre image", "Other image"))
                        }
                        .buttonStyle(.borderless)
                    }
                    .id(ObjectIdentifier(picture))
                    .padding(.vertical, 6)
                }
            case .nothing, .name, .mood:
                status
                mood
            }
        }
        .listRowBackground(palette.surface)
    }

    // MARK: - The banner, the picture, the name

    private var head: some View {
        let tones = RooftopChatStyleEngine.bannerGradient(color)
        return VStack(alignment: .leading, spacing: 0) {
            LinearGradient(
                colors: [Color(hexString: tones.mid) ?? palette.accent, Color(hexString: tones.bottom) ?? palette.bg],
                startPoint: .top, endPoint: .bottom
            )
            .profileHeader(app.activeUserProfile().profileBanner, fallbackHeight: 76)
            .overlay(alignment: .topTrailing) {
                Button(action: photo) {
                    Image(systemName: "paintpalette")
                        .font(.icon(size: 15, weight: .semibold))
                        .foregroundColor(.white)
                        .frame(width: 34, height: 34)
                        .background(Color.black.opacity(0.6), in: Circle())
                        .padding(12)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.borderless)
                .accessibilityLabel(app.l10n.t("Changer la photo et la couleur", "Change photo and color"))
                .accessibilityIdentifier("profile-palette")
            }

            HStack(alignment: .top, spacing: 14) {
                avatar.padding(.top, -36)
                if open != .name { identity.padding(.top, 8) }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 16)
            .padding(.bottom, open == .name ? 8 : 14)

            if open == .name { nameField.padding(.horizontal, 16).padding(.bottom, 14) }
        }
    }

    private var avatar: some View {
        Button(action: photo) {
            RooftopAvatarView(name: app.account.name ?? "Rooftop", avatarID: app.myAvatar, isHome: true, colorHex: color, size: 76)
                .padding(4)
                .background(palette.surface, in: Circle())
                .overlay(alignment: .bottomTrailing) {
                    Image(systemName: "camera")
                        .font(.icon(size: 12, weight: .semibold))
                        .foregroundColor(.white)
                        .frame(width: 28, height: 28)
                        .background(palette.accent, in: Circle())
                }
        }
        .buttonStyle(.borderless)
        .accessibilityLabel(app.l10n.t("Changer la photo et la couleur", "Change photo and color"))
        .accessibilityIdentifier("profile-avatar")
    }

    private var identity: some View {
        VStack(alignment: .leading, spacing: 4) {
            Button { write(.name, app.myShownName) } label: {
                HStack(spacing: 7) {
                    Text(app.myShownName)
                        .font(.ui(.title3, .bold))
                        .foregroundColor(palette.textPrimary)
                        .lineLimit(1)
                    ForEach(app.inventory.badges.filter(\.equipped).prefix(3)) { badge in
                        if let image = RooftopAssets.badgeImage(for: badge.id) {
                            Image(uiImage: image).resizable().scaledToFit().frame(width: 18, height: 18)
                        }
                    }
                    Image(systemName: "pencil")
                        .font(.icon(size: 15, weight: .medium))
                        .foregroundColor(palette.textSecondary)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.borderless)
            .accessibilityLabel("\(app.l10n.t("Nom affiché", "Display name")), \(app.myShownName), \(app.l10n.edit)")
            .accessibilityIdentifier("profile-name")

            if let handle = app.account.name, !handle.isEmpty {
                HStack(spacing: 10) {
                    Text("@\(handle)").foregroundColor(palette.textMuted).lineLimit(1)
                    Button(app.l10n.t("Copier mon lien d'ami", "Copy my friend link")) {
                        UIPasteboard.general.string = app.myFriendLink
                        app.showToast(app.l10n.t(
                            "Lien d'ami copié · Partage-le pour qu'on t'ajoute",
                            "Friend link copied · Share it so others can add you"
                        ))
                    }
                    .font(.ui(.subheadline, .semibold))
                    .foregroundColor(palette.accentText)
                    .buttonStyle(.borderless)
                    .fixedSize()
                }
                .font(.ui(.subheadline))
            }
        }
    }

    private var nameField: some View {
        VStack(alignment: .leading, spacing: 6) {
            ProfileField(hint: app.l10n.t("Nom affiché", "Display name"), text: $text, max: ProfileChange.nameMax, busy: busy, focus: $writing, save: saveText, cancel: stopWriting)
            Text(error ?? app.l10n.t("32 caractères au plus. Ton @identifiant ne change pas.", "32 characters at most. Your @handle does not change."))
                .font(.ui(.caption))
                .foregroundColor(error == nil ? palette.textMuted : palette.dangerText)
        }
    }

    // MARK: - The status and the message

    private var status: some View {
        // The system's own menu, with each status in its colour.
        Picker(selection: Binding(get: { app.myStatus }, set: { app.setPresence(status: $0) })) {
            ForEach(PresenceStatus.allCases, id: \.self) { one in
                Label {
                    Text(name(of: one))
                } icon: {
                    Image(uiImage: Self.dot(tint(of: one), hollow: one == .invisible))
                }
                .tag(one)
            }
        } label: {
            Text(app.l10n.t("Statut", "Status")).foregroundColor(palette.textPrimary)
        }
        .pickerStyle(.menu)
        .tint(palette.textSecondary)
    }

    @ViewBuilder private var mood: some View {
        let label = app.l10n.t("Message perso", "Personal message")
        if open == .mood {
            VStack(alignment: .leading, spacing: 6) {
                Text(label).font(.ui(.footnote, .semibold)).foregroundColor(palette.textMuted)
                ProfileField(hint: label, text: $text, max: ProfileChange.moodMax, busy: busy, focus: $writing, save: saveText, cancel: stopWriting)
                if let error { Text(error).font(.ui(.caption)).foregroundColor(palette.dangerText) }
            }
            .padding(.vertical, 4)
        } else {
            Button { write(.mood, app.myMood) } label: {
                HStack {
                    Text(label).foregroundColor(palette.textPrimary)
                    Spacer(minLength: 12)
                    Text(app.myMood.isEmpty ? app.l10n.t("Ajouter", "Add") : app.myMood)
                        .font(.ui(.body, app.myMood.isEmpty ? .semibold : .regular))
                        .foregroundColor(app.myMood.isEmpty ? palette.accentText : palette.textSecondary)
                        .lineLimit(1)
                }
            }
            .accessibilityIdentifier("profile-mood")
        }
    }

    // MARK: - What a tap does

    private func photo() {
        guard !busy else { return }
        writing = false
        error = nil
        open = open == .photo || open == .crop ? .nothing : .photo
    }

    private func write(_ what: Open, _ now: String) {
        guard !busy else { return }
        text = now
        error = nil
        open = what
    }

    private func stopWriting() {
        writing = false
        error = nil
        open = .nothing
    }

    private func saveText() {
        guard !busy, open == .name || open == .mood else { return }
        let named = open == .name
        let clean = ServerText.oneLine(text, named ? ProfileChange.nameMax : ProfileChange.moodMax)
        if clean == (named ? app.myShownName : app.myMood) { return stopWriting() }
        if named, clean.isEmpty {
            error = app.l10n.t("Le nom ne peut pas être vide.", "Name cannot be empty.")
            return
        }
        busy = true
        error = nil
        Task {
            let why = await app.saveProfile(named ? .name(clean) : .mood(clean))
            busy = false
            if let why { error = why } else { stopWriting() }
        }
    }

    private func read(_ item: PhotosPickerItem) async {
        let raw = try? await item.loadTransferable(type: Data.self)
        // Upright, and no larger than what a zoom can use.
        let upright = await Task.detached { raw.flatMap { RooftopImageDecoder.downsample(data: $0, maxPixelSize: RooftopImageDecoder.lightboxMaxPixelSize) } }.value
        guard let upright, upright.size.width > 0, upright.size.height > 0 else {
            app.showToast(app.l10n.t("Impossible de lire cette image", "Could not read this image"))
            return
        }
        picture = upright
        open = .crop
    }

    // MARK: - The four statuses

    private func name(of status: PresenceStatus) -> String {
        switch status {
        case .online: return app.l10n.online
        case .away: return app.l10n.away
        case .busy: return app.l10n.busy
        case .invisible: return app.l10n.invisible
        }
    }

    private func tint(of status: PresenceStatus) -> Color {
        switch status {
        case .online: return palette.success
        case .away: return palette.warning
        case .busy: return palette.danger
        case .invisible: return palette.textMuted
        }
    }

    /// A menu tints its symbols in one colour: these are pictures, which keep theirs.
    private static func dot(_ color: Color, hollow: Bool) -> UIImage {
        UIGraphicsImageRenderer(size: CGSize(width: 14, height: 14)).image { _ in
            let ring = UIBezierPath(ovalIn: CGRect(x: 2, y: 2, width: 10, height: 10).insetBy(dx: hollow ? 1 : 0, dy: hollow ? 1 : 0))
            UIColor(color).set()
            ring.lineWidth = 2
            if hollow { ring.stroke() } else { ring.fill() }
        }.withRenderingMode(.alwaysOriginal)
    }
}

/// The picture and the colour. Each tap is kept at once.
private struct ProfilePhotoPanel: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette

    @Binding var picked: PhotosPickerItem?
    @Binding var pickingBanner: Bool
    private func selection(banner: Bool) -> Binding<PhotosPickerItem?> {
        Binding(get: { picked }, set: { value in
            if value != nil { pickingBanner = banner }
            picked = value
        })
    }
    @Binding var tried: String?
    let color: String
    let close: () -> Void

    @State private var all = false

    private let six = Array(repeating: GridItem(.flexible(), spacing: 8), count: 6)

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            title(app.l10n.t("Photo", "Photo"))
            HStack(spacing: 8) {
                PhotosPicker(selection: selection(banner: false), matching: .images) {
                    ProfileButton.Face(label: app.l10n.t("Importer une photo", "Upload photo"), symbol: "photo.badge.plus", main: true, wide: true)
                }
                .buttonStyle(.borderless)
                if app.myAvatar?.isEmpty == false {
                    ProfileButton(label: app.l10n.t("Retirer", "Remove"), symbol: "trash") { app.saveProfileOrSay(.avatar(nil)) }
                }
            }
            HStack(spacing: 8) {
                PhotosPicker(selection: selection(banner: true), matching: .images) {
                    ProfileButton.Face(label: app.l10n.t("Bannière du profil", "Profile banner"), symbol: "photo", wide: true)
                }
                .buttonStyle(.borderless)
                if app.activeUserProfile().profileBanner != nil {
                    ProfileButton(label: app.l10n.t("Retirer", "Remove"), symbol: "trash") { app.saveProfileOrSay(.banner(nil)) }
                }
            }
            LazyVGrid(columns: six, spacing: 10) {
                ForEach(ProfileAvatars.shown(worn: worn, all: all), id: \.self) { slot in
                    Button { app.saveProfileOrSay(.avatar("preset:\(slot)")) } label: {
                        if let image = RooftopAssets.avatarImage(slot: slot) {
                            Image(uiImage: image)
                                .resizable()
                                .scaledToFill()
                                .clipShape(Circle())
                                .padding(3)
                                .overlay(Circle().stroke(slot == worn ? palette.accentText : Color.clear, lineWidth: 2.5))
                        }
                    }
                    .buttonStyle(.borderless)
                    .accessibilityLabel("\(app.l10n.t("Avatar", "Avatar")) \(slot + 1)")
                    .accessibilityAddTraits(slot == worn ? .isSelected : [])
                }
            }
            Button(all ? app.l10n.t("Afficher moins", "Show fewer") : app.l10n.t("Voir les 32 avatars", "See all 32 avatars")) { all.toggle() }
                .font(.ui(.footnote, .semibold))
                .foregroundColor(palette.accentText)
                .buttonStyle(.borderless)

            title(app.l10n.t("Couleur de ta carte et de ton nom", "Color of your card and name"))
            LazyVGrid(columns: six, spacing: 8) {
                ForEach(Array(RooftopChatStyleEngine.quickColors.enumerated()), id: \.element) { i, hex in
                    let on = hex.caseInsensitiveCompare(color) == .orderedSame
                    Button { app.saveProfileOrSay(.color(hex)) } label: {
                        RoundedRectangle(cornerRadius: 8, style: .continuous)
                            .fill(Color(hexString: hex) ?? palette.accent)
                            .frame(height: 30)
                            .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(on ? palette.textPrimary : palette.border, lineWidth: on ? 2 : 1))
                            .overlay { if on { Image(systemName: "checkmark").font(.icon(size: 13, weight: .bold)).foregroundColor(.white) } }
                    }
                    .buttonStyle(.borderless)
                    .accessibilityLabel("\(app.l10n.t("Couleur", "Color")) \(i + 1)")
                    .accessibilityAddTraits(on ? .isSelected : [])
                }
            }
            HueBar(color: color, tried: $tried)
            HStack {
                Spacer()
                ProfileButton(label: app.l10n.done, action: close)
            }
        }
    }

    /// The ready-made picture worn, also the one given to who chose none.
    private var worn: Int? {
        guard let avatar = app.myAvatar, !avatar.isEmpty else { return RooftopAssets.avatarPresetSlot(for: app.account.name ?? "Rooftop") }
        return RooftopAssets.presetAvatarIndex(from: avatar)
    }

    private func title(_ words: String) -> some View {
        Text(words).font(.ui(.footnote, .semibold)).foregroundColor(palette.textSecondary)
    }
}

enum ProfileAvatars {
    /// Twelve of the 32, spread over the whole set, as on the other apps.
    static let few = [0, 3, 6, 8, 11, 14, 17, 19, 22, 25, 28, 30]

    /// The one worn always shows.
    static func shown(worn: Int?, all: Bool) -> [Int] {
        if all { return Array(0..<RooftopAssets.avatarPresetCount) }
        guard let worn, !few.contains(worn) else { return few }
        return [worn] + few.dropLast()
    }
}

/// Any colour, on the rainbow: the card follows the finger, and keeps the colour where it is let go.
private struct HueBar: View {
    @EnvironmentObject private var app: AppModel
    let color: String
    @Binding var tried: String?

    private static let rainbow = Gradient(colors: (0...12).compactMap { Color(hexString: RooftopChatStyleEngine.hueColor(Double($0) / 12)) })
    private var free: Bool { !RooftopChatStyleEngine.quickColors.contains { $0.caseInsensitiveCompare(color) == .orderedSame } }

    var body: some View {
        GeometryReader { space in
            let width = max(space.size.width, 1)
            Capsule()
                .fill(LinearGradient(gradient: Self.rainbow, startPoint: .leading, endPoint: .trailing))
                .frame(height: 14)
                .overlay(alignment: .leading) {
                    if free {
                        Circle()
                            .fill(Color(hexString: color) ?? .white)
                            .overlay(Circle().stroke(Color.white, lineWidth: 3))
                            .frame(width: 24, height: 24)
                            .offset(x: CGFloat(RooftopChatStyleEngine.huePlace(color)) * (width - 24))
                    }
                }
                .frame(maxHeight: .infinity)
                .contentShape(Rectangle())
                .highPriorityGesture(
                    DragGesture(minimumDistance: 0)
                        .onChanged { tried = RooftopChatStyleEngine.hueColor(Double($0.location.x / width)) }
                        .onEnded { keep(Double($0.location.x / width)) }
                )
        }
        .frame(height: 30)
        // The rainbow is the same way round in every language.
        .environment(\.layoutDirection, .leftToRight)
        .accessibilityElement()
        .accessibilityLabel(app.l10n.t("Couleur libre", "Custom color"))
        .accessibilityIdentifier("profile-hue")
        .accessibilityAdjustableAction { way in
            keep(RooftopChatStyleEngine.huePlace(color) + (way == .increment ? 1.0 : -1.0) / 24)
        }
    }

    private func keep(_ place: Double) {
        let hex = RooftopChatStyleEngine.hueColor(place)
        tried = hex
        Task {
            if let why = await app.saveProfile(.color(hex)) { app.showToast(why) }
            if tried == hex { tried = nil }
        }
    }
}

/// A line to write on, with OK and a cross.
struct ProfileField: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette

    let hint: String
    @Binding var text: String
    let max: Int
    let busy: Bool
    var focus: FocusState<Bool>.Binding
    let save: () -> Void
    let cancel: () -> Void

    var body: some View {
        HStack(spacing: 8) {
            TextField(hint, text: $text)
                .font(.ui(.body))
                .foregroundColor(palette.textPrimary)
                .focused(focus)
                .submitLabel(.done)
                .onSubmit(save)
                .disabled(busy)
                .padding(.horizontal, 12)
                .frame(height: 44)
                .background(palette.bg, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(palette.accent, lineWidth: 1.5))
                .onChange(of: text) { now in
                    let kept = ServerText.cut(now, max)
                    if kept != now { text = kept }
                }
            ProfileButton(label: "OK", main: true, busy: busy, action: save)
            Button(action: cancel) {
                Image(systemName: "xmark")
                    .font(.icon(size: 14, weight: .semibold))
                    .foregroundColor(palette.textMuted)
                    .frame(width: 30, height: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.borderless)
            .disabled(busy)
            .accessibilityLabel(app.l10n.cancel)
        }
        .onAppear { focus.wrappedValue = true }
    }
}

/// The round buttons of the card.
struct ProfileButton: View {
    let label: String
    var symbol: String?
    var main = false
    var busy = false
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Face(label: label, symbol: symbol, main: main).opacity(busy ? 0 : 1).overlay { if busy { ProgressView() } }
        }
        .buttonStyle(.borderless)
        .disabled(busy)
    }

    /// How it looks, for the system's photo picker, which is a button of its own.
    struct Face: View {
        @Environment(\.rooftopPalette) private var palette
        let label: String
        var symbol: String?
        var main = false
        var wide = false

        var body: some View {
            HStack(spacing: 7) {
                if let symbol { Image(systemName: symbol).font(.icon(size: 14, weight: .semibold)) }
                Text(label).font(.ui(.subheadline, .semibold)).lineLimit(1).minimumScaleFactor(0.8)
            }
            .foregroundColor(main ? .white : palette.textPrimary)
            .padding(.horizontal, 14)
            .frame(maxWidth: wide ? .infinity : nil)
            .frame(height: 42)
            .background(main ? palette.accent : palette.surfaceElevated, in: Capsule())
            .overlay(Capsule().stroke(main ? Color.clear : palette.border, lineWidth: 1))
            .contentShape(Capsule())
        }
    }
}
