import SwiftUI

/// What the window opens on.
struct RoomWindow: Identifiable {
    let id = UUID()
    var kind: RoomDraft.Kind = .text
    /// The category renamed, instead of something made.
    var renaming: Category?
}

/// One window for a text room, a voice room and a category, made or renamed. It closes once the server shows it, and
/// says why when it does not.
struct NewRoomSheet: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette
    @Environment(\.dismiss) private var dismiss
    let window: RoomWindow
    /// What makes it, when making it is not all: the home enters the room it opens.
    let make: ((RoomDraft) async -> String?)?

    private enum Field { case name, topic }

    @State private var draft: RoomDraft
    @State private var busy = false
    @State private var error: String?
    /// The server it was opened on.
    @State private var opened: String?
    @FocusState private var focus: Field?

    init(window: RoomWindow, make: ((RoomDraft) async -> String?)? = nil) {
        self.window = window
        self.make = make
        _draft = State(initialValue: RoomDraft(kind: window.renaming == nil ? window.kind : .category, name: window.renaming?.name ?? ""))
    }

    private var isRoom: Bool { draft.kind != .category }

    var body: some View {
        SheetPage(title: title, held: busy) {
            VStack(alignment: .leading, spacing: 12) {
                if window.renaming == nil {
                    SheetChoice(options: [
                        (.text, app.l10n.t("Texte", "Text"), "number"),
                        (.voice, app.l10n.t("Vocal", "Voice"), "speaker.wave.2"),
                        (.category, app.l10n.t("Catégorie", "Category"), "folder")
                    ], picked: $draft.kind)
                }
                SheetField(label: app.l10n.t("Nom", "Name"), text: $draft.name, max: ServerText.nameMax, focused: focus == .name)
                    .focused($focus, equals: .name)
                    .submitLabel(.done)
                    .onSubmit(save)
                    .accessibilityIdentifier("room-name")
                if isRoom {
                    SheetField(label: app.l10n.t("Sujet, facultatif", "Topic (optional)"), text: $draft.topic, max: ServerText.topicMax, focused: focus == .topic)
                        .focused($focus, equals: .topic)
                        .submitLabel(.done)
                        .onSubmit(save)
                        .accessibilityIdentifier("room-topic")
                    if !app.categories.isEmpty { categories }
                    lock
                } else if window.renaming == nil {
                    Text(app.l10n.t("Elle range les salons sous un même titre. Pour la renommer, la même fenêtre s'ouvre avec son nom.", "It groups rooms under one title. To rename it, this same window opens with its name."))
                        .font(.ui(.footnote))
                        .foregroundColor(palette.textMuted)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if let error { Text(error).font(.ui(.footnote)).foregroundColor(palette.dangerText) }
                HStack(spacing: 10) {
                    CardButton(app.l10n.cancel, nil) { dismiss() }.disabled(busy)
                    CardButton(yes, nil, .main, busy: busy, action: save)
                        .disabled(draft.cleanName.isEmpty)
                        .opacity(draft.cleanName.isEmpty ? 0.5 : 1)
                        .accessibilityIdentifier("room-save")
                }
                .padding(.top, 2)
            }
            .disabled(busy)
        }
        .onAppear {
            if opened == nil { opened = app.activeServerURL }
            focus = .name
        }
        .onChange(of: app.activeServerURL) { url in if url != opened { dismiss() } }
        .onChange(of: draft.kind) { _ in error = nil }
    }

    private var title: String {
        if window.renaming != nil { return app.l10n.t("Renommer la catégorie", "Rename category") }
        return isRoom ? app.l10n.t("Nouveau salon", "New room") : app.l10n.t("Nouvelle catégorie", "New category")
    }

    private var yes: String {
        if window.renaming != nil { return app.l10n.t("Renommer", "Rename") }
        return isRoom ? app.l10n.t("Créer le salon", "Create the room") : app.l10n.t("Créer la catégorie", "Create category")
    }

    private var categories: some View {
        VStack(alignment: .leading, spacing: 4) {
            SheetHeading(app.l10n.t("Catégorie", "Category"))
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    SheetChip(label: app.l10n.t("Aucune", "None"), on: draft.among(app.categories).category == nil) { draft.category = nil }
                    ForEach(app.categories.sorted { $0.position < $1.position }) { one in
                        SheetChip(label: one.name, on: draft.category == one.id) { draft.category = one.id }
                    }
                }
                .padding(.horizontal, 1)
            }
        }
    }

    private var lock: some View {
        Toggle(isOn: $draft.closed) {
            HStack(spacing: 12) {
                Image(systemName: "lock").font(.icon(.callout, .medium)).foregroundColor(palette.textSecondary).frame(width: 32)
                VStack(alignment: .leading, spacing: 1) {
                    Text(app.l10n.t("Salon privé", "Private room")).font(.ui(.subheadline, .semibold)).foregroundColor(palette.textPrimary)
                    Text(app.l10n.t("Seules les personnes invitées entrent", "Only invited people can enter")).font(.ui(.footnote)).foregroundColor(palette.textMuted)
                }
            }
        }
        .tint(palette.accent)
        .padding(.vertical, 2)
        .accessibilityIdentifier("room-private")
    }

    private func save() {
        guard !busy, !draft.cleanName.isEmpty else { return }
        if let was = window.renaming, was.name == draft.cleanName { return dismiss() }
        focus = nil
        busy = true
        error = nil
        Task {
            if let was = window.renaming {
                error = await app.changeServer(.renameCategory(id: was.id, name: draft.cleanName))
            } else if let make {
                error = await make(draft)
            } else {
                error = await app.create(draft)
            }
            busy = false
            if error == nil { dismiss() }
        }
    }
}
