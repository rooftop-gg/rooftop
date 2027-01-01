import SwiftUI

/// Signing in to a self-hosted server with an account of its own: the desktop's card (`modals/add_space.rs`), in the phone's
/// own rows.
struct SelfHostSignInParts: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette

    let pending: PendingSelfHost
    let onLeave: () -> Void

    @State private var form: SelfHostForm
    @State private var error: String?
    @State private var busy = false
    @State private var showPassword = false
    @State private var task: Task<Void, Never>?
    @FocusState private var focused: Field?

    private enum Field: CaseIterable { case email, password, code, handle, serverPassword }

    init(pending: PendingSelfHost, form: SelfHostForm, onLeave: @escaping () -> Void) {
        self.pending = pending
        self.onLeave = onLeave
        _form = State(initialValue: form)
    }

    private var l10n: L10n { app.l10n }
    private var step: SelfHostForm.Step { form.step(pending) }

    private var fields: [Field] {
        let own: [Field]
        switch step {
        case .serverPassword: own = []
        case .handle: own = [.handle]
        case .sendCode: own = [.email]
        case .checkCode: own = [.email, .code, .handle]
        case .signIn: own = [.email, .password]
        case .create: own = [.email, .password, .handle]
        }
        return own + (pending.needsPassword ? [.serverPassword] : [])
    }

    var body: some View {
        Section {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(pending.name)
                        .font(.ui(.headline, .semibold))
                        .foregroundColor(palette.textPrimary)
                        .lineLimit(1)
                    Text(AddServer.customServerHost(pending.base))
                        .font(.ui(.footnote))
                        .foregroundColor(palette.textMuted)
                        .lineLimit(1)
                }
                Spacer(minLength: 8)
                if pending.needsAccount {
                    Text(pending.admin != nil ? l10n.t("Propriétaire", "Owner") : l10n.t("Compte local", "Local account"))
                        .font(.ui(.caption, .semibold))
                        .foregroundColor(palette.accentText)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 3)
                        .background(palette.accent.opacity(0.16), in: Capsule())
                }
            }
            .accessibilityElement(children: .combine)
        } footer: {
            if pending.needsAccount {
                Text(l10n.t("Compte local isolé sur ce serveur (jamais partagé avec rooftop.gg).", "Isolated local account on this server (never shared with rooftop.gg)."))
                    .font(.ui(.footnote))
                    .foregroundColor(palette.textMuted)
            }
        }
        .listRowBackground(palette.surface)

        Section {
            if form.choosesWay(pending) {
                Picker("", selection: Binding(get: { form.way }, set: { way in change { $0.take(way) } })) {
                    Text(l10n.t("Mot de passe", "Password")).tag(SelfHostForm.Way.password)
                    Text(l10n.t("Code e-mail", "Email code")).tag(SelfHostForm.Way.code)
                }
                .pickerStyle(.segmented)
            }
            if step == .signIn || step == .create {
                Picker("", selection: Binding(get: { form.creating }, set: { on in change { $0.create(on) } })) {
                    Text(l10n.t("Connexion", "Sign in")).tag(false)
                    Text(l10n.t("Créer un compte", "Create account")).tag(true)
                }
                .pickerStyle(.segmented)
            }
            ForEach(fields, id: \.self) { field($0) }
            if let words = error ?? pending.error {
                Text(words)
                    .font(.ui(.footnote))
                    .foregroundColor(palette.dangerText)
                    .accessibilityIdentifier("selfhost-error")
            }
            Button(action: submit) {
                HStack {
                    Text(busy ? l10n.t("Connexion…", "Signing in…") : form.act(pending, l10n))
                        .font(.ui(.body, .semibold))
                        .foregroundColor(busy ? palette.textMuted : palette.accent)
                    Spacer()
                    if busy { ProgressView().tint(palette.accent) }
                }
            }
            .accessibilityIdentifier("selfhost-submit")
            .disabled(busy)
            Button(l10n.cancel, action: cancel)
                .foregroundColor(palette.textMuted)
        }
        .listRowBackground(palette.surface)
        .onChange(of: pending.auth) { _ in form.keep(to: pending) }
        .onDisappear { task?.cancel() }
    }

    // MARK: - Fields

    @ViewBuilder private func field(_ which: Field) -> some View {
        switch which {
        case .email:
            plain(TextField(l10n.t("ton@email.com", "you@example.com"), text: bound(\.email)), .email)
                .keyboardType(.emailAddress)
                .textContentType(.emailAddress)
        case .password:
            secret(l10n.t("Mot de passe du compte", "Account password"), bound(\.password), .password)
        case .code:
            plain(TextField(l10n.t("Code à 6 chiffres", "6-digit code"), text: bound(\.code)), .code)
                .keyboardType(.numberPad)
                .textContentType(.oneTimeCode)
        case .handle:
            plain(TextField(l10n.t("Pseudo sur ce serveur (3 à 16 car.)", "Handle on this server (3 to 16 chars)"), text: bound(\.handle)), .handle)
        case .serverPassword:
            secret(l10n.t("Mot de passe du serveur", "Server password"), bound(\.serverPassword), .serverPassword)
        }
    }

    private func secret(_ hint: String, _ text: Binding<String>, _ which: Field) -> some View {
        HStack(spacing: 10) {
            Group {
                if showPassword { plain(TextField(hint, text: text), which) } else { plain(SecureField(hint, text: text), which) }
            }
            Button { showPassword.toggle() } label: {
                Image(systemName: showPassword ? "eye.slash" : "eye")
                    .font(.icon(size: 15, weight: .medium))
                    .foregroundColor(palette.textMuted)
            }
            .buttonStyle(.borderless)
            .accessibilityLabel(showPassword ? l10n.t("Masquer le mot de passe", "Hide password") : l10n.t("Afficher le mot de passe", "Show password"))
        }
    }

    private func plain(_ input: some View, _ which: Field) -> some View {
        input
            .foregroundColor(palette.textPrimary)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .focused($focused, equals: which)
            .submitLabel(which == fields.last ? .go : .next)
            .onSubmit { next(after: which) }
            .disabled(busy)
    }

    private func bound(_ part: WritableKeyPath<SelfHostForm, String>) -> Binding<String> {
        Binding(get: { form[keyPath: part] }, set: { now in
            guard form[keyPath: part] != now else { return }
            form[keyPath: part] = now
            error = nil
        })
    }

    private func next(after which: Field) {
        guard let at = fields.firstIndex(of: which), at + 1 < fields.count else { return submit() }
        focused = fields[at + 1]
    }

    // MARK: - Acts

    private func change(_ act: (inout SelfHostForm) -> Void) {
        task?.cancel()
        busy = false
        error = nil
        act(&form)
    }

    /// Back to the address, or to the server when it is a saved one.
    private func cancel() {
        let saved = app.customServer(forURL: pending.base) != nil
        app.cancelSelfHost()
        if saved { onLeave() }
    }

    private func submit() {
        guard !busy else { return }
        busy = true
        error = nil
        let sent = form
        task = Task {
            let answer = await app.submitSelfHost(sent)
            guard !Task.isCancelled else { return }
            busy = false
            switch answer {
            case .entered: onLeave()
            case .codeSent:
                form.codeSent = true
                focused = .code
            case .refused(let words): error = words
            case .dropped: break
            }
        }
    }
}
