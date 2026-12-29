import SwiftUI
import UniformTypeIdentifiers

/// The soundbox of a call: a tap plays a sound to everyone there, a long press keeps it among the favourites, makes it
/// one's entrance sound, or changes one's own.
struct SoundboxSheet: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette
    @ObservedObject var box: SoundboxModel
    @State private var choosing = false
    @State private var renaming: OwnSound?
    @State private var name = ""
    @State private var emoji = ""

    private var l10n: L10n { app.l10n }

    var body: some View {
        SheetPage(title: l10n.t("Soundbox", "Soundbox")) {
            VStack(alignment: .leading, spacing: 14) {
                if !box.mayPlay {
                    Label(l10n.t("Écoute seule dans ce salon", "Listen-only in this room"), systemImage: "headphones")
                        .font(.ui(.footnote, .semibold))
                        .foregroundColor(palette.warning)
                }
                let favorites = box.favorites.compactMap { Soundbox.sound($0, own: box.own) }
                if !favorites.isEmpty {
                    heading("★ \(l10n.t("Favoris", "Favorites"))")
                    grid { ForEach(favorites, id: \.key) { tile($0) } }
                }
                heading("Rooftop")
                starters("rooftop")
                heading("\(l10n.t("Les tiens", "Yours")) (\(box.own.count)/\(Soundbox.ownMax))")
                grid {
                    ForEach(box.own, id: \.file) { tile(.file($0.file, name: $0.name), own: $0) }
                    addTile
                }
                Text(l10n.t("Un fichier audio : ses 5 premières secondes deviennent ton son", "An audio file: its first 5 seconds become your sound"))
                    .font(.ui(.footnote))
                    .foregroundColor(palette.textMuted)
                entranceRow
            }
        } foot: {
            SoundboxVolume(box: box).padding(.top, 10)
        }
        .overlay(alignment: .top) { SoundboxNote(box: box).padding(.top, 14).allowsHitTesting(false) }
        .fileImporter(isPresented: $choosing, allowedContentTypes: [.audio]) { result in
            if case .success(let url) = result { box.add(url) }
        }
        .alert(l10n.t("Renommer / Emoji", "Rename / Emoji"), isPresented: Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } }), presenting: renaming) { sound in
            TextField(l10n.t("Nom du son", "Sound name"), text: $name)
            TextField(l10n.t("Emoji", "Emoji"), text: Binding(
                get: { emoji },
                // `:name:`, one of a server's own, is cut only once written.
                set: { emoji = $0.hasPrefix(":") ? $0 : Soundbox.emoji($0) }
            ))
            Button(l10n.t("Enregistrer", "Save")) { box.rename(sound, name: name, emoji: emoji) }
            Button(l10n.cancel, role: .cancel) {}
        }
    }

    private func heading(_ words: String) -> some View {
        Text(words)
            .font(.ui(.caption, .bold))
            .foregroundColor(palette.textMuted)
            .accessibilityAddTraits(.isHeader)
    }

    private func grid<Tiles: View>(@ViewBuilder _ tiles: () -> Tiles) -> some View {
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 78), spacing: 8)], spacing: 8, content: tiles)
    }

    private func starters(_ group: String) -> some View {
        grid { ForEach(Soundbox.starters.filter { $0.group == group }) { tile(.box($0.id)) } }
    }

    private func face(_ symbol: Text, _ words: String) -> some View {
        VStack(spacing: 4) {
            symbol.font(.ui(.title2))
            Text(words)
                .font(.ui(.caption2, .medium))
                .foregroundColor(palette.textPrimary)
                .lineLimit(1)
        }
        .padding(.horizontal, 6)
        .padding(.vertical, 10)
        .frame(maxWidth: .infinity)
        .background(palette.surfaceElevated, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(palette.border, lineWidth: 1))
        .contentShape(Rectangle())
    }

    private func tile(_ sound: PlayedSound, own: OwnSound? = nil) -> some View {
        let starred = box.favorites.contains(sound.key)
        let isEntrance = box.entrance == sound.key
        // One's own, also among the favourites.
        let mine = own ?? box.own.first { PlayedSound.file($0.file, name: $0.name) == sound }
        return Button { box.play(sound) } label: { face(Text(box.emoji(sound)), box.name(sound)) }
            .buttonStyle(.plain)
            .accessibilityLabel(box.name(sound))
            .overlay(alignment: .topTrailing) {
                if starred {
                    Image(systemName: "star.fill")
                        .font(.icon(size: 9))
                        .foregroundColor(palette.warning)
                        .padding(5)
                        .accessibilityHidden(true)
                }
            }
            .contextMenu {
                Button { box.toggleFavorite(sound) } label: {
                    Label(starred ? l10n.t("Retirer des favoris", "Remove from favorites") : l10n.t("Ajouter aux favoris", "Add to favorites"), systemImage: starred ? "star.slash" : "star")
                }
                Button { box.setEntrance(isEntrance ? nil : sound.key) } label: {
                    Label(isEntrance ? l10n.t("Retirer du son d'entrée", "Clear entrance sound") : l10n.t("Définir comme son d'entrée", "Set as entrance sound"), systemImage: "speaker.wave.2")
                }
                if let mine {
                    Button {
                        (name, emoji, renaming) = (mine.name, mine.emoji ?? "🔊", mine)
                    } label: {
                        Label(l10n.t("Renommer / Emoji", "Rename / Emoji"), systemImage: "pencil")
                    }
                    Button(role: .destructive) { box.remove(mine) } label: {
                        Label(l10n.t("Retirer ce son", "Remove this sound"), systemImage: "trash")
                    }
                }
            }
    }

    private var addTile: some View {
        Button { choosing = true } label: {
            face(Text("+"), l10n.t("Ajouter", "Add"))
                .opacity(box.adding ? 0 : 1)
                .overlay { if box.adding { ProgressView() } }
        }
        .buttonStyle(.plain)
        .foregroundColor(palette.accent)
        .disabled(box.adding)
    }

    private var entranceRow: some View {
        HStack(spacing: 8) {
            Text(l10n.t("Son d'entrée vocal", "Voice entrance sound"))
                .font(.ui(.subheadline, .semibold))
                .foregroundColor(palette.textPrimary)
            Spacer(minLength: 8)
            Picker(l10n.t("Son d'entrée vocal", "Voice entrance sound"), selection: Binding(get: { box.entranceSound?.key ?? "" }, set: { box.setEntrance($0) })) {
                Text(l10n.t("Aucun", "None")).tag("")
                Section("Rooftop") { choices("rooftop") }
                if !box.own.isEmpty {
                    Section(l10n.t("Les tiens", "Yours")) {
                        ForEach(box.own, id: \.file) { choice(.file($0.file, name: $0.name)) }
                    }
                }
            }
            .labelsHidden()
            .pickerStyle(.menu)
            Button { if let sound = box.entranceSound { box.preview(sound) } } label: {
                Image(systemName: "play.fill")
                    .font(.icon(.callout))
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .foregroundColor(box.entranceSound == nil ? palette.textMuted : palette.accent)
            .disabled(box.entranceSound == nil)
            .accessibilityLabel(l10n.t("Écouter un aperçu", "Preview"))
        }
    }

    private func choices(_ group: String) -> some View {
        ForEach(Soundbox.starters.filter { $0.group == group }) { choice(.box($0.id)) }
    }

    private func choice(_ sound: PlayedSound) -> some View {
        Text("\(box.emoji(sound)) \(box.name(sound))").tag(sound.key)
    }
}

/// How loud the soundbox plays on this phone.
struct SoundboxVolume: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette
    @ObservedObject var box: SoundboxModel

    var body: some View {
        let label = app.l10n.t("Volume de la Soundbox", "Soundbox volume")
        let percent = "\(Int((box.volume * 100).rounded())) %"
        VStack(spacing: 2) {
            HStack {
                Text(label).foregroundColor(palette.textPrimary)
                Spacer(minLength: 8)
                Text(percent).foregroundColor(palette.textMuted)
            }
            .font(.ui(.subheadline, .medium))
            .accessibilityHidden(true)
            Slider(value: $box.volume, in: 0...1)
                .tint(palette.accent)
                .accessibilityLabel(label)
                .accessibilityValue(percent)
        }
    }
}

/// Around whoever just played a sound.
struct SoundboxGlow: View {
    @Environment(\.rooftopPalette) private var palette
    @ObservedObject var box: SoundboxModel
    let id: String

    var body: some View {
        let on = box.glowing.contains(id)
        RoundedRectangle(cornerRadius: 16, style: .continuous)
            .stroke(palette.accent, lineWidth: 3)
            .opacity(on ? 1 : 0)
            .animation(.easeOut(duration: 0.2), value: on)
            .allowsHitTesting(false)
            .accessibilityHidden(true)
    }
}

/// What was refused, or who played what in a private call: said over the call's windows.
struct SoundboxNote: View {
    @Environment(\.rooftopPalette) private var palette
    @ObservedObject var box: SoundboxModel

    var body: some View {
        if let note = box.note {
            Text(note)
                .font(.ui(.subheadline, .medium))
                .foregroundColor(palette.textPrimary)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 16)
                .padding(.vertical, 10)
                .background(palette.surfaceHighlight, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                .padding(.horizontal, 16)
        }
    }
}
