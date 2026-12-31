import SwiftUI

/// Translates what is written, or asks for the language first. Held down, it always asks. Nothing is sent to the conversation.
struct DraftTranslateButton: View {
    let destination: ChatDestination
    @Binding var draft: String
    /// The words written are those of an encrypted message, being edited.
    let sealed: Bool
    let onOpen: () -> Void
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette
    @State private var lang: String?
    @State private var picking = false
    @State private var asking: Task<Void, Never>?

    var body: some View {
        face
            .frame(width: 32, height: 32)
            .contentShape(Rectangle())
            .onTapGesture { press() }
            .onLongPressGesture { ask() }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(name)
            .accessibilityAddTraits(.isButton)
            .accessibilityAction { press() }
            .accessibilityAction(named: Text(app.l10n.t("Traduire la réponse en", "Translate reply to"))) { ask() }
            .onAppear { lang = app.store.draftLang(conversation) }
            // The conversation left, or the translation turned off: the answer is no longer waited for.
            .onDisappear { stop() }
            .sheet(isPresented: $picking) {
                DraftLangSheet(chosen: lang) { code in
                    app.store.setDraftLang(code, for: conversation)
                    lang = app.store.draftLang(conversation)
                    if code != nil { translate() }
                }
            }
    }

    @ViewBuilder private var face: some View {
        if asking != nil {
            ProgressView().controlSize(.small)
        } else if let lang {
            Text(lang.uppercased())
                .font(.ui(size: 13, weight: .bold))
                .foregroundColor(palette.accentText)
                .frame(width: 32, height: 32)
                .background(palette.accentSoft, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
        } else {
            Image(systemName: "globe").font(.icon(size: 18)).foregroundColor(palette.textSecondary)
        }
    }

    private var name: String {
        guard let chosen = TranslateLang.of(lang) else { return app.l10n.t("Traduire ma réponse…", "Translate my reply…") }
        return app.l10n.t("Traduire la réponse en", "Translate reply to") + " " + chosen.native
    }

    private var conversation: String { destination.draftKey }

    private var isEmpty: Bool { draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    private func press() {
        if lang != nil, !isEmpty { translate() } else { ask() }
    }

    private func ask() {
        guard !app.draftPlace(destination, sealed: sealed).encrypted else { return app.showToast(app.translationSealed) }
        onOpen()
        picking = true
    }

    private func stop() {
        asking?.cancel()
        asking = nil
    }

    private func translate() {
        guard let lang, !isEmpty, app.translateOn else { return }
        let asked = draft
        let sealed = self.sealed
        guard asked.trimmingCharacters(in: .whitespacesAndNewlines).utf16.count <= DraftTranslation.maxChars else {
            app.showToast(app.l10n.t("Message trop long pour la traduction (1 000 caractères max).", "Message too long to translate (1,000 chars max)."))
            return
        }
        stop()
        asking = Task {
            do {
                let reply = try await app.api.translateDraft(text: asked, targetLang: lang) { app.draftPlace(destination, sealed: sealed) }
                guard !Task.isCancelled else { return }
                asking = nil
                guard app.draftPlace(destination, sealed: sealed).open else { return }
                guard !reply.text.isEmpty else { return app.showToast(app.translateRefused(nil)) }
                switch DraftTranslation.answer(asked: asked, now: draft, sameLanguage: reply.sameLanguage) {
                case .replace: draft = reply.text
                case .already: app.showToast(app.l10n.t("Déjà dans cette langue.", "Already in that language."))
                case .leave: break
                }
            } catch {
                guard !Task.isCancelled else { return }
                asking = nil
                switch error as? DraftStay {
                case .gone: break
                case .encrypted: app.showToast(app.translationSealed)
                case .unknown, nil: app.showToast(app.translateRefused(error as? TranslateRefusal))
                }
            }
        }
    }
}

extension AppModel {
    var translationSealed: String {
        l10n.t("Traduction serveur désactivée sur les messages chiffrés de bout en bout.", "Server translation is disabled on end-to-end encrypted messages.")
    }

    func translateRefused(_ why: TranslateRefusal?) -> String {
        switch why {
        case .burst: return l10n.t("Trop de traductions en peu de temps, réessaie dans quelques secondes.", "Too many translations at once, try again in a few seconds.")
        case .day: return l10n.t("Limite quotidienne de traduction atteinte.", "Daily translation limit reached.")
        case .everyone: return l10n.t("Traduction temporairement indisponible aujourd'hui.", "Translation is temporarily unavailable today.")
        case nil: return l10n.t("Traduction indisponible pour le moment.", "Translation is unavailable right now.")
        }
    }
}

private struct DraftLangSheet: View {
    let chosen: String?
    let pick: (String?) -> Void
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette
    @Environment(\.dismiss) private var dismiss
    @State private var asked = ""

    var body: some View {
        let found = TranslateLang.search(asked)
        let recent = asked.isEmpty ? app.store.recentDraftLangs.compactMap { TranslateLang.of($0) } : []
        NavigationStack {
            List {
                if !recent.isEmpty {
                    Section(app.l10n.t("Récents", "Recent")) { lines(recent) }
                }
                Section(recent.isEmpty ? "" : app.l10n.t("Toutes les langues", "All languages")) {
                    lines(found)
                    if found.isEmpty {
                        Text(app.l10n.t("Aucune langue trouvée", "No language found"))
                            .foregroundColor(palette.textMuted)
                            .listRowBackground(palette.surface)
                    }
                }
            }
            .scrollContentBackground(.hidden)
            .background(palette.bg)
            .searchable(text: $asked, placement: .navigationBarDrawer(displayMode: .always), prompt: app.l10n.t("Rechercher une langue…", "Search a language…"))
            .navigationTitle(app.l10n.t("Traduire la réponse en", "Translate reply to"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(app.l10n.cancel) { dismiss() } }
                if chosen != nil {
                    ToolbarItem(placement: .destructiveAction) { Button(app.l10n.t("Effacer", "Clear")) { choose(nil) } }
                }
            }
        }
    }

    private func lines(_ langs: [TranslateLang]) -> some View {
        ForEach(langs) { one in
            LanguageLine(name: one.native, on: chosen == one.code) { choose(one.code) }
        }
    }

    private func choose(_ code: String?) {
        dismiss()
        pick(code)
    }
}
