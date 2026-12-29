import SwiftUI

/// How the app looks and in which languages, on one page: the same parts, in the same order, as on the web
/// (`src/app/settings/look.ts`), the desktop (`native/src/ui/settings/appearance`) and Android (`LookScreen.kt`).
struct AppearanceSettingsView: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette
    @State private var showStyleSheet = false

    private let scaleStops: [(label: String, value: Double)] = [
        ("85%", 0.85),
        ("100%", 1.0),
        ("115%", 1.15),
        ("130%", 1.30),
    ]

    var body: some View {
        List {
            Group {
                look
                messages
                languages
            }
            .listRowBackground(palette.surface)
        }
        .scrollContentBackground(.hidden)
        .screenGround()
        .navigationTitle(app.l10n.t("Apparence et langue", "Appearance & language"))
        .navigationBarTitleDisplayMode(.inline)
        .sheet(isPresented: $showStyleSheet) {
            ChatStyleSheetView()
        }
    }

    private var look: some View {
        Section(app.l10n.appearance) {
            VStack(alignment: .leading, spacing: 10) {
                Text(app.l10n.t("Thème", "Theme")).foregroundColor(palette.textPrimary)
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 14) {
                        ForEach(RooftopThemeChoice.allCases) { choice in
                            theme(choice)
                        }
                    }
                    .padding(3)
                }
            }

            AmbiancePicker()

            VStack(alignment: .leading, spacing: 10) {
                Text(app.l10n.t("Taille du texte", "Text size")).foregroundColor(palette.textPrimary)
                Picker(app.l10n.t("Taille du texte", "Text size"), selection: Binding(
                    get: { app.fontScale },
                    set: { app.updateFontScale($0) }
                )) {
                    ForEach(scaleStops, id: \.value) { stop in
                        Text(stop.label).tag(stop.value)
                    }
                }
                .pickerStyle(.segmented)
            }
        }
    }

    private func theme(_ choice: RooftopThemeChoice) -> some View {
        let id = RooftopPaletteId(rawValue: choice.rawValue)
        let name = id?.displayName ?? app.l10n.t("Système", "System")
        let on = app.themeChoice == choice
        return Button {
            app.updateTheme(choice)
        } label: {
            VStack(spacing: 5) {
                ZStack {
                    if let id {
                        let colors = RooftopPalette.palette(for: id)
                        Circle().fill(colors.bg)
                        Circle().fill(colors.accent).frame(width: 15, height: 15)
                    } else {
                        Circle().fill(palette.surfaceElevated)
                        Image(systemName: "circle.lefthalf.filled").foregroundColor(palette.textSecondary)
                    }
                }
                .frame(width: 38, height: 38)
                .overlay(Circle().stroke(on ? palette.accent : palette.border, lineWidth: on ? 2.5 : 1))
                Text(name)
                    .font(.ui(.caption2, on ? .semibold : .regular))
                    .foregroundColor(on ? palette.textPrimary : palette.textMuted)
                    .lineLimit(1)
            }
        }
        .buttonStyle(.plain)
        .accessibilityLabel(name)
        .accessibilityAddTraits(on ? .isSelected : [])
    }

    private var messages: some View {
        Section(app.l10n.t("Style des messages", "Message style")) {
            Button {
                showStyleSheet = true
            } label: {
                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(app.l10n.t("Personnaliser mes messages", "Customize my messages"))
                            .foregroundColor(palette.textPrimary)
                        Text(RooftopChatStyleEngine.hasExpressiveStyle(app.myStyle)
                             ? app.l10n.t("Style personnalisé actif", "Custom style active")
                             : app.l10n.t("Couleurs, polices, effets et cadres", "Colors, fonts, effects, and frames"))
                            .font(.ui(.caption))
                            .foregroundColor(palette.textMuted)
                    }
                    Spacer()
                    Image(systemName: "chevron.right")
                        .font(.icon(.caption, .semibold))
                        .foregroundColor(palette.textMuted)
                }
            }

            VStack(alignment: .leading, spacing: 10) {
                Text(app.l10n.t("Styles des autres", "Others' styles")).foregroundColor(palette.textPrimary)
                Picker(app.l10n.t("Styles des autres", "Others' styles"), selection: Binding(
                    get: { app.chatStyleView },
                    set: { app.updateChatStyleView($0) }
                )) {
                    ForEach(ChatStyleView.allCases) { view in
                        Text(app.lang == .fr ? view.labelFr : view.labelEn).tag(view)
                    }
                }
                .pickerStyle(.segmented)
            }
        }
    }

    private var languages: some View {
        Section(app.l10n.t("Langue et traduction", "Language & translation")) {
            NavigationLink {
                AppLanguageList()
            } label: {
                line("globe", app.l10n.t("Langue de l'appli", "App language"), app.lang.nativeName)
            }

            Toggle(isOn: Binding(get: { app.translateOn }, set: { app.updateTranslateOn($0) })) {
                Label {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(app.l10n.t("Traduction du chat", "Chat translation")).foregroundColor(palette.textPrimary)
                        Text(app.l10n.t("Dans les salons et messages privés", "In rooms and direct messages"))
                            .font(.ui(.caption))
                            .foregroundColor(palette.textMuted)
                    }
                } icon: {
                    Image(systemName: "character.bubble")
                }
            }

            if app.translateOn {
                NavigationLink {
                    ChatLanguageList()
                } label: {
                    line(
                        "character.bubble",
                        app.l10n.t("Langue de traduction", "Translation language"),
                        TranslateLang.of(app.translateLang)?.native ?? app.l10n.t("Automatique", "Automatic")
                    )
                }
            }
        }
    }

    private func line(_ symbol: String, _ name: String, _ value: String) -> some View {
        HStack {
            Label { Text(name).foregroundColor(palette.textPrimary) } icon: { Image(systemName: symbol) }
            Spacer()
            Text(value)
                .font(.ui(.subheadline))
                .foregroundColor(palette.textMuted)
                .lineLimit(1)
        }
    }
}

/// One language to choose, the one in use ticked.
struct LanguageLine: View {
    @Environment(\.rooftopPalette) private var palette
    let name: String
    var about: String?
    let on: Bool
    let pick: () -> Void

    var body: some View {
        Button(action: pick) {
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    Text(name).foregroundColor(palette.textPrimary)
                    if let about {
                        Text(about).font(.ui(.caption)).foregroundColor(palette.textMuted)
                    }
                }
                Spacer()
                if on {
                    Image(systemName: "checkmark").foregroundColor(palette.accent)
                }
            }
        }
        .accessibilityAddTraits(on ? .isSelected : [])
        .listRowBackground(palette.surface)
    }
}

private struct AppLanguageList: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        List {
            ForEach(RooftopLang.allCases) { one in
                LanguageLine(name: one.nativeName, on: app.lang == one) {
                    app.updateLanguage(one)
                    dismiss()
                }
            }
        }
        .scrollContentBackground(.hidden)
        .screenGround()
        .navigationTitle(app.l10n.t("Langue de l'appli", "App language"))
        .navigationBarTitleDisplayMode(.inline)
    }
}

private struct ChatLanguageList: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette
    @Environment(\.dismiss) private var dismiss
    @State private var asked = ""

    var body: some View {
        let found = TranslateLang.search(asked)
        List {
            if asked.isEmpty {
                LanguageLine(
                    name: app.l10n.t("Automatique", "Automatic"),
                    about: app.l10n.t("La langue de l'appli : {0}", "The app's language: {0}")
                        .replacingOccurrences(of: "{0}", with: TranslateLang.target(chosen: nil, app: app.lang).native),
                    on: app.translateLang == nil
                ) { pick(nil) }
            }
            ForEach(found) { one in
                LanguageLine(name: one.native, on: app.translateLang == one.code) { pick(one.code) }
            }
            if found.isEmpty {
                Text(app.l10n.t("Aucune langue trouvée", "No language found"))
                    .foregroundColor(palette.textMuted)
                    .listRowBackground(palette.surface)
            }
        }
        .scrollContentBackground(.hidden)
        .screenGround()
        .searchable(text: $asked, placement: .navigationBarDrawer(displayMode: .always), prompt: app.l10n.t("Rechercher une langue…", "Search a language…"))
        .navigationTitle(app.l10n.t("Langue de traduction", "Translation language"))
        .navigationBarTitleDisplayMode(.inline)
    }

    private func pick(_ code: String?) {
        app.updateTranslateLang(code)
        dismiss()
    }
}
