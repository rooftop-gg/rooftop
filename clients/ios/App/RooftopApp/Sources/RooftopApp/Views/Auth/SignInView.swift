import SwiftUI
import UIKit

/// Real UIKit `UITextField` configured strictly for iOS `.oneTimeCode` AutoFill from Mail & Messages.
/// SwiftUI's `TextField` with `.foregroundColor(.clear)` often fails to trigger iOS QuickType OTP suggestions;
/// a real first-responder `UITextField` overlaid transparently over the 6 digit slots works reliably on iOS 16–26.
private struct NativeOTPTextField: UIViewRepresentable {
    @Binding var code: String
    @Binding var isFocused: Bool
    var refusedCode: String
    var label: String
    var onChange: (String) -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(self)
    }

    func makeUIView(context: Context) -> OTPField {
        let tf = OTPField()
        tf.delegate = context.coordinator
        tf.keyboardType = .numberPad
        tf.textContentType = .oneTimeCode
        tf.autocorrectionType = .no
        tf.autocapitalizationType = .none
        tf.spellCheckingType = .no
        tf.smartDashesType = .no
        tf.smartQuotesType = .no
        tf.smartInsertDeleteType = .no
        tf.backgroundColor = .clear
        // Non-zero alpha + standard font size keeps UIKit AutoFill & QuickType heuristics active while visually transparent.
        tf.textColor = UIColor.white.withAlphaComponent(0.01)
        tf.tintColor = .clear
        tf.font = .monospacedDigitSystemFont(ofSize: 24, weight: .bold)
        tf.accessibilityLabel = label
        tf.addTarget(context.coordinator, action: #selector(Coordinator.editingChanged(_:)), for: .editingChanged)
        tf.onAttachedToWindow = { field in
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.12) {
                if field.window != nil && !field.isFirstResponder {
                    field.becomeFirstResponder()
                }
            }
        }
        return tf
    }

    func updateUIView(_ uiView: OTPField, context: Context) {
        context.coordinator.parent = self
        if uiView.text != code {
            uiView.text = code
        }
        if isFocused && !uiView.isFirstResponder && uiView.window != nil {
            DispatchQueue.main.async {
                uiView.becomeFirstResponder()
            }
        }
    }

    final class OTPField: UITextField {
        var onAttachedToWindow: ((OTPField) -> Void)?

        override func didMoveToWindow() {
            super.didMoveToWindow()
            if window != nil {
                onAttachedToWindow?(self)
            }
        }

        override func caretRect(for position: UITextPosition) -> CGRect { .zero }
        override func selectionRects(for range: UITextRange) -> [UITextSelectionRect] { [] }
    }

    final class Coordinator: NSObject, UITextFieldDelegate {
        var parent: NativeOTPTextField

        init(_ parent: NativeOTPTextField) {
            self.parent = parent
        }

        /// What the field takes of `raw`, and what it tells when that is not the code it had.
        private func take(_ raw: String, in textField: UITextField) {
            let next = SignIn.nextCode(before: parent.code, raw: raw, refusedCode: parent.refusedCode)
            if textField.text != next { textField.text = next }
            guard parent.code != next else { return }
            parent.code = next
            parent.onChange(next)
        }

        @objc func editingChanged(_ textField: UITextField) {
            take(textField.text ?? "", in: textField)
        }

        func textField(
            _ textField: UITextField,
            shouldChangeCharactersIn range: NSRange,
            replacementString string: String
        ) -> Bool {
            // Allow AutoFill / paste strings containing spaces or dashes (e.g. "123 456" -> "123456").
            let current = textField.text ?? ""
            guard let swiftRange = Range(range, in: current) else { return true }
            take(current.replacingCharacters(in: swiftRange, with: string), in: textField)
            return false
        }

        func textFieldDidBeginEditing(_ textField: UITextField) {
            if !parent.isFocused {
                DispatchQueue.main.async { self.parent.isFocused = true }
            }
        }

        func textFieldDidEndEditing(_ textField: UITextField) {
            if parent.isFocused {
                DispatchQueue.main.async { self.parent.isFocused = false }
            }
        }
    }
}

/// One screen for the three steps: the address, the code, the name. The logo holds still, and the address once given stays
/// on one line above the step at hand, with the way back to it.
public struct SignInView: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette
    @Environment(\.openURL) private var openURL

    private enum Step { case email, code, name }
    private enum Field { case email, name }

    @State private var email = ""
    @State private var rememberEmail = false
    @State private var restoredEmail = false
    /// The address the code went to: none before it is sent.
    @State private var sentTo: String?
    @State private var resendFrom = Date.distantPast
    @State private var code = ""
    @State private var refusedCode = ""
    @State private var codeFocused = false
    @State private var name = ""
    @State private var busy = false
    @State private var refusal: SignInRefusal?
    @State private var addingOwnServer = false

    @FocusState private var focused: Field?

    public init() {}

    /// Signed in and still here: the account has no name yet.
    private var step: Step {
        if app.account.signedIn { return .name }
        return sentTo == nil ? .email : .code
    }

    private var codeRefused: Bool { !code.isEmpty && code == refusedCode }
    /// Low screens keep the field and the keyboard together with a smaller logo, the same at every step.
    private var low: Bool { UIScreen.main.bounds.height < 700 }

    public var body: some View {
        ScrollView {
            VStack(spacing: 0) {
                RooftopLogoMark(size: low ? 48 : 64)
                    .shadow(color: palette.accent.opacity(0.35), radius: 14, y: 6)
                    .accessibilityHidden(true)
                RooftopWordmark(fontSize: 20)
                    .padding(.top, low ? 8 : 12)
                Text(title)
                    .font(.ui(.title2, .bold))
                    .foregroundColor(palette.textPrimary)
                    .multilineTextAlignment(.center)
                    .accessibilityAddTraits(.isHeader)
                    .padding(.top, low ? 12 : 20)
                Text(line)
                    .font(.ui(.subheadline))
                    .foregroundColor(palette.textSecondary)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, 6)

                VStack(spacing: 14) {
                    switch step {
                    case .email: emailStep
                    case .code: codeStep
                    case .name: nameStep
                    }
                }
                .padding(18)
                .background(palette.surface, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).stroke(palette.border, lineWidth: 1))
                .padding(.top, 18)

                if step == .email { ownServers }

                Text("Rooftop \(RooftopConfig.appVersionString)")
                    .font(.ui(.caption2))
                    .foregroundColor(palette.textMuted)
                    .padding(.top, 20)
            }
            .frame(maxWidth: 440)
            .frame(maxWidth: .infinity)
            .padding(.horizontal, 24)
            .padding(.top, low ? 12 : 36)
            .padding(.bottom, 28)
        }
        .scrollDismissesKeyboard(.interactively)
        .background(palette.bg.ignoresSafeArea())
        // Left without signing in: nothing waits any more. Once signed in, nothing did.
        .sheet(isPresented: Binding(get: { addingOwnServer }, set: { shown in
            addingOwnServer = shown
            if !shown, app.pendingSelfHost != nil { app.cancelSelfHost() }
        })) {
            NavigationStack {
                AddServerView()
                    .toolbar {
                        ToolbarItem(placement: .cancellationAction) {
                            Button(app.l10n.t("Fermer", "Close")) { addingOwnServer = false }
                        }
                    }
            }
            .environmentObject(app)
            .environment(\.rooftopPalette, palette)
            // A sheet does not take it from the page under it.
            .environment(\.layoutDirection, app.lang.isRTL ? .rightToLeft : .leftToRight)
        }
        .onChange(of: email) { address in
            if address != app.store.rememberedEmail { rememberEmail = false }
        }
        .onAppear {
            guard !restoredEmail else { return }
            restoredEmail = true
            if let saved = app.store.rememberedEmail, !saved.isEmpty {
                email = saved
                rememberEmail = true
            }
        }
    }

    private var title: String {
        switch step {
        case .email: return app.l10n.signInTitle
        case .code: return app.l10n.enterCodeTitle
        case .name: return app.l10n.choosePseudoTitle
        }
    }

    private var line: String {
        switch step {
        case .email: return app.l10n.signInSubtitle
        case .code: return app.l10n.t("Entre le code à 6 chiffres reçu par e-mail.", "Enter the 6-digit code from your email.")
        case .name: return app.l10n.t("3 à 16 lettres, chiffres, _ . -", "3 to 16 letters, digits, _ . -")
        }
    }

    /// The way in of who has no account here, on a server someone runs themselves.
    private var ownServers: some View {
        VStack(spacing: 12) {
            if !app.savedCustomServers.isEmpty {
                SettingsAct(label: app.l10n.t("Retourner à mes serveurs", "Back to my servers")) { app.openOwnServers() }
            }
            SettingsAct(label: app.l10n.t("Serveur auto-hébergé uniquement ?", "Self-hosted server only?")) { addingOwnServer = true }
        }
        .disabled(busy)
        .padding(.top, 18)
    }

    // MARK: - The address

    @ViewBuilder private var emailStep: some View {
        field(app.l10n.emailPlaceholder, text: $email, .email)
            .keyboardType(.emailAddress)
            .textContentType(.emailAddress)
            .submitLabel(.go)
            .onSubmit { Task { await requestCode(email) } }
        refusalLine

        if let fixed = SignIn.emailFix(email) {
            Button {
                email = fixed
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: "wand.and.stars")
                    Text("\(app.l10n.t("Tu voulais dire", "Did you mean")) \(fixed)\(app.lang == .fr ? " ?" : "?")")
                }
                .font(.ui(.footnote, .medium))
                .foregroundColor(palette.accentText)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        }

        Toggle(isOn: $rememberEmail) {
            Text(app.l10n.rememberEmail)
                .font(.ui(.footnote))
                .foregroundColor(palette.textSecondary)
        }
        .tint(palette.accent)

        mainButton(app.l10n.sendCode, off: !SignIn.emailFits(email)) { await requestCode(email) }

        Button {
            Task { await signInPasskey() }
        } label: {
            HStack(spacing: 8) {
                Image(systemName: "person.badge.key.fill")
                Text(app.l10n.signInWithPasskey)
                    .font(.ui(.subheadline, .semibold))
            }
            .foregroundColor(palette.textPrimary)
            .frame(maxWidth: .infinity)
            .padding(.vertical, 12)
            .background(palette.surfaceElevated, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(palette.border, lineWidth: 1))
        }
        .disabled(busy)
        .opacity(busy ? 0.55 : 1)

        // Coming in is agreeing to the rules, which say what may be reported and what is done about it.
        Button {
            if let rules = URL(string: "https://rooftop.gg/rules") { openURL(rules) }
        } label: {
            (Text(app.l10n.t("En continuant, tu acceptes les ", "By continuing, you accept the "))
                + Text(app.l10n.t("règles de la communauté", "community rules")).underline().foregroundColor(palette.textPrimary)
                + Text("."))
                .font(.ui(.footnote))
                .foregroundColor(palette.textMuted)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
        }
        .accessibilityAddTraits(.isLink)
    }

    // MARK: - The code

    @ViewBuilder private var codeStep: some View {
        givenAddress(sentTo ?? "") {
            sentTo = nil
            code = ""
            refusedCode = ""
            codeFocused = false
            refusal = nil
        }

        ZStack {
            // The six boxes show the code; the real field over them takes the keys, the paste and the code of the mail.
            HStack(spacing: 8) {
                let digits = Array(code)
                ForEach(0..<SignIn.codeLength, id: \.self) { idx in
                    let active = codeFocused && idx == digits.count
                    Text(idx < digits.count ? String(digits[idx]) : "")
                        .font(.ui(size: 24, weight: .bold))
                        .foregroundColor(palette.textPrimary)
                        .frame(maxWidth: .infinity)
                        .frame(height: 52)
                        .background(palette.surfaceElevated, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                        .overlay(
                            RoundedRectangle(cornerRadius: 12, style: .continuous)
                                .stroke(codeRefused ? palette.danger : active ? palette.accent : palette.border, lineWidth: active ? 2 : 1)
                        )
                }
            }
            .environment(\.layoutDirection, .leftToRight)
            .allowsHitTesting(false)
            .accessibilityHidden(true)

            NativeOTPTextField(code: $code, isFocused: $codeFocused, refusedCode: refusedCode, label: line) { typed in
                codeTyped(typed)
            }
            .frame(maxWidth: .infinity)
            .frame(height: 52)
        }
        refusalLine

        mainButton(app.l10n.continueLabel, off: code.count < SignIn.codeLength || codeRefused) { await submitCode() }

        HStack(spacing: 12) {
            Button {
                if let mail = URL(string: "message://") { openURL(mail) }
            } label: {
                Label(app.l10n.t("Ouvrir ma boîte mail", "Open my inbox"), systemImage: "envelope.open")
                    .font(.ui(.footnote, .semibold))
                    .foregroundColor(palette.accentText)
            }
            Spacer()
            PasteButton(payloadType: String.self) { strings in
                let typed = SignIn.nextCode(before: "", raw: strings.first ?? "", refusedCode: "")
                guard !typed.isEmpty else { return }
                code = typed
                codeTyped(typed)
            }
            .buttonBorderShape(.capsule)
            .tint(palette.accent)
        }

        TimelineView(.periodic(from: .now, by: 1)) { now in
            let left = Int(resendFrom.timeIntervalSince(now.date).rounded(.up))
            HStack(spacing: 5) {
                if left > 0 {
                    Text(app.l10n.t("Renvoyer le code dans {0} s", "Resend the code in {0}s").replacingOccurrences(of: "{0}", with: String(left)))
                        .foregroundColor(palette.textMuted)
                } else {
                    Text(app.l10n.t("Rien reçu ? Vérifie tes spams.", "Nothing yet? Check your spam."))
                        .foregroundColor(palette.textMuted)
                    Button(app.l10n.resendCode) { Task { await requestCode(sentTo ?? "") } }
                        .font(.ui(.footnote, .semibold))
                        .foregroundColor(palette.accentText)
                        .disabled(busy)
                }
            }
            .font(.ui(.footnote))
        }
        .onAppear { codeFocused = true }
    }

    // MARK: - The name

    @ViewBuilder private var nameStep: some View {
        givenAddress(app.account.email ?? "") {
            busy = true
            Task {
                await app.signOut()
                sentTo = nil
                name = ""
                refusal = nil
                busy = false
            }
        }
        field(app.l10n.t("Ton pseudo", "Your handle"), text: $name, .name)
            .textContentType(.username)
            .submitLabel(.go)
            .onSubmit { Task { await saveName() } }
            .onChange(of: name) { typed in
                if typed.count > SignIn.pseudoMax { name = String(typed.prefix(SignIn.pseudoMax)) }
            }
            .onAppear { focused = .name }
        refusalLine
        mainButton(app.l10n.t("Entrer sur Rooftop", "Enter Rooftop"), off: name.trimmingCharacters(in: .whitespaces).count < 3) { await saveName() }
    }

    // MARK: - What the steps share

    private func field(_ placeholder: String, text: Binding<String>, _ which: Field) -> some View {
        TextField(placeholder, text: text)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .focused($focused, equals: which)
            .padding(14)
            .background(palette.surfaceElevated, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .stroke(focused == which ? palette.accent : palette.border, lineWidth: focused == which ? 1.5 : 1)
            )
            .foregroundColor(palette.textPrimary)
            // The refusal was about what was there before.
            .onChange(of: text.wrappedValue) { _ in refusal = nil }
    }

    private func givenAddress(_ address: String, change: @escaping () -> Void) -> some View {
        HStack(spacing: 10) {
            Image(systemName: "checkmark")
                .font(.icon(.footnote, .semibold))
                .foregroundColor(palette.success)
                .accessibilityHidden(true)
            Text(address)
                .foregroundColor(palette.textSecondary)
                .lineLimit(1)
                .truncationMode(.middle)
            Spacer(minLength: 8)
            Button(app.l10n.t("Changer", "Change"), action: change)
                .font(.ui(.subheadline, .semibold))
                .foregroundColor(palette.accentText)
                .accessibilityLabel(app.l10n.changeEmail)
                .disabled(busy)
        }
        .font(.ui(.subheadline))
        .padding(.horizontal, 14)
        .frame(minHeight: 44)
        .background(palette.surfaceElevated, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    }

    @ViewBuilder private var refusalLine: some View {
        if let refusal {
            Text(refusal.why(app.l10n))
                .font(.ui(.footnote, .medium))
                .foregroundColor(palette.dangerText)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private func mainButton(_ label: String, off: Bool, action: @escaping () async -> Void) -> some View {
        Button {
            Task { await action() }
        } label: {
            HStack {
                if busy { ProgressView().tint(.white) }
                Text(label).font(.ui(.headline))
            }
            .foregroundColor(.white)
            .frame(maxWidth: .infinity)
            .padding(.vertical, 14)
            .background(palette.accent, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        }
        .disabled(busy || off)
        .opacity(busy || off ? 0.55 : 1)
    }

    // MARK: - What is asked of the server

    private func requestCode(_ address: String) async {
        let address = SignIn.normalizeEmail(address)
        guard !busy else { return }
        guard SignIn.emailFits(address) else { refusal = SignInRefusal(.badEmail, .email); return }
        let again = sentTo != nil
        busy = true
        defer { busy = false }
        refusal = nil
        do {
            let wait = try await app.sendOTP(email: address)
            resendFrom = Date().addingTimeInterval(TimeInterval(wait))
            // The new code takes the place of the one before.
            code = ""
            refusedCode = ""
            sentTo = address
            codeFocused = true
            if again { app.showToast(app.l10n.t("Nouveau code envoyé par e-mail.", "New code sent by email.")) }
            else { UIAccessibility.post(notification: .screenChanged, argument: nil) }
        } catch {
            let why = SignInRefusal(.email, error)
            if let wait = why.retryAfter, wait > 0 { resendFrom = Date().addingTimeInterval(TimeInterval(wait)) }
            refusal = why
        }
    }

    private func signInPasskey() async {
        refusal = nil
        busy = true
        defer { busy = false }
        do {
            try await app.signInWithPasskey()
        } catch PasskeyError.cancelled {
            return
        } catch {
            refusal = SignInRefusal(.code, error)
        }
    }

    private func codeTyped(_ typed: String) {
        // The refusal was about the code before.
        refusal = nil
        if typed.count == SignIn.codeLength { Task { await submitCode() } }
    }

    private func submitCode() async {
        let sent = code
        guard let sentTo, sent.count == SignIn.codeLength, !codeRefused, !busy else { return }
        busy = true
        defer { busy = false }
        refusal = nil
        do {
            try await app.verifyOTP(email: sentTo, code: sent, rememberEmail: rememberEmail)
            code = ""
        } catch {
            let why = SignInRefusal(.code, error)
            if why.endsTheCode { refusedCode = sent }
            refusal = why
        }
    }

    private func saveName() async {
        let wanted = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !busy else { return }
        guard SignIn.pseudoFits(wanted) else { refusal = SignInRefusal(.chars, .name); return }
        busy = true
        defer { busy = false }
        refusal = nil
        do {
            try await app.updateAccountName(wanted)
        } catch {
            refusal = SignInRefusal(.name, error)
        }
    }
}
