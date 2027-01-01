import Foundation

/// A self-hosted server found at the address given, which asks for an account of its own, its password, or both.
public struct PendingSelfHost: Equatable, Sendable {
    public let base: String
    public let name: String
    public let icon: String?
    public let invite: String?
    /// The owner's key, of whoever claims the server.
    public let admin: String?
    public var auth: SelfHostAuthMethods
    public var needsAccount: Bool
    public var needsPassword: Bool
    /// Signed in there already, without a handle yet.
    var session: String?
    public var error: String?
    /// The room its link leads to.
    var visit: RoomVisit?

    public init(
        base: String,
        name: String,
        icon: String? = nil,
        invite: String? = nil,
        admin: String? = nil,
        auth: SelfHostAuthMethods = .init(),
        needsAccount: Bool = true,
        needsPassword: Bool = false,
        error: String? = nil
    ) {
        self.base = base
        self.name = name
        self.icon = icon
        self.invite = invite
        self.admin = admin
        self.auth = auth
        self.needsAccount = needsAccount
        self.needsPassword = needsPassword
        self.error = error
    }
}

/// What is typed to sign in to such a server, and what is asked next. The same steps and words as the desktop's
/// (`modals/add_space.rs`, `spaces/add_server.rs`).
struct SelfHostForm: Equatable {
    enum Way { case password, code }
    enum Step { case serverPassword, handle, sendCode, checkCode, signIn, create }

    private(set) var way = Way.password
    private(set) var creating = false
    var codeSent = false
    var email = ""
    var password = ""
    var code = ""
    var handle = ""
    var serverPassword = ""

    init(_ pending: PendingSelfHost, email: String = "", handle: String = "") {
        self.email = email
        self.handle = handle
        choose(pending)
    }

    /// Where one starts: whoever claims a server has no account on it yet.
    mutating func choose(_ pending: PendingSelfHost) {
        take(pending.auth.emailPassword ? .password : .code)
        creating = way == .password && pending.admin != nil
    }

    /// What the server takes has changed: the way one was on stays when it still does.
    mutating func keep(to pending: PendingSelfHost) {
        if way == .password ? !pending.auth.emailPassword : !pending.auth.emailCode { choose(pending) }
    }

    mutating func take(_ way: Way) {
        self.way = way
        creating = false
        codeSent = false
        code = ""
    }

    mutating func create(_ on: Bool) { creating = on }

    func step(_ pending: PendingSelfHost) -> Step {
        if !pending.needsAccount { return .serverPassword }
        if pending.session != nil { return .handle }
        if way == .code { return codeSent ? .checkCode : .sendCode }
        return creating ? .create : .signIn
    }

    func choosesWay(_ pending: PendingSelfHost) -> Bool {
        pending.needsAccount && pending.session == nil && pending.auth.emailPassword && pending.auth.emailCode
    }

    var cleanHandle: String { handle.trimmingCharacters(in: .whitespacesAndNewlines) }
    var cleanEmail: String { email.trimmingCharacters(in: .whitespacesAndNewlines) }
    var digits: String { code.filter { $0.isASCII && $0.isNumber } }

    /// What is missing before anything is asked of the server, nil when it can be.
    func wrong(_ pending: PendingSelfHost, _ l10n: L10n) -> String? {
        if pending.needsPassword, serverPassword.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return l10n.t("Mot de passe requis pour ce serveur.", "A password is required for this server.")
        }
        let step = step(pending)
        if [.sendCode, .checkCode, .signIn, .create].contains(step), !cleanEmail.contains("@") {
            return l10n.t("Entre une adresse e-mail valide.", "Enter a valid email address.")
        }
        let noPassword = password.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        if step == .create, noPassword || password.count < 8 {
            return l10n.t("Mot de passe : 8 caractères minimum.", "Password must be at least 8 characters.")
        }
        if step == .signIn, noPassword { return l10n.t("Entre ton mot de passe.", "Enter your password.") }
        if step == .checkCode, digits.count != SignIn.codeLength {
            return l10n.t("Entre le code à 6 chiffres reçu par e-mail.", "Enter the 6-digit code sent by email.")
        }
        // Left empty by who has one already: the server says whether it is missing.
        if step == .handle || ([.create, .checkCode].contains(step) && !cleanHandle.isEmpty), !(3...SignIn.pseudoMax).contains(cleanHandle.count) {
            return l10n.t("Le pseudo doit faire 3 à 16 caractères.", "Handle must be 3 to 16 characters.")
        }
        return nil
    }

    func act(_ pending: PendingSelfHost, _ l10n: L10n) -> String {
        switch step(pending) {
        case .serverPassword: return l10n.t("Se connecter", "Connect")
        case .handle: return l10n.t("Valider le pseudo", "Save handle")
        case .sendCode: return l10n.t("Envoyer le code", "Send code")
        case .create: return l10n.t("Créer le compte", "Create account")
        case .checkCode, .signIn: return l10n.t("Se connecter", "Sign in")
        }
    }

    /// The words for what the server answered, never its code. `mails`: it can send one.
    static func words(_ code: String, way: Way, mails: Bool = true, _ l10n: L10n) -> String {
        switch code {
        case "exists": return l10n.t("Un compte existe déjà avec cet e-mail. Connecte-toi.", "An account already exists with this email. Sign in instead.")
        case "wrong" where way == .password, "bad_credentials", "invalid_credentials", "wrong_password":
            return l10n.t("E-mail ou mot de passe incorrect.", "Incorrect email or password.")
        case "wrong", "invalid_otp", "expired", "max_attempts": return l10n.t("Code invalide ou expiré.", "Invalid or expired code.")
        case "weak_password": return l10n.t("Mot de passe : 8 caractères minimum.", "Password must be at least 8 characters.")
        case "method_disabled": return l10n.t("Cette méthode de connexion est désactivée sur ce serveur.", "This sign-in method is disabled on this server.")
        case "invalid", "disposable", "no_mx": return l10n.t("Entre une adresse e-mail valide.", "Enter a valid email address.")
        case "taken": return l10n.t("Ce pseudo est déjà pris sur ce serveur.", "That handle is already taken on this server.")
        case "reserved": return l10n.t("Ce pseudo est réservé.", "That handle is reserved.")
        case "chars": return l10n.t("3 à 16 lettres, chiffres, _ . -", "3 to 16 letters, digits, _ . -")
        case "handle_required": return l10n.t("Choisis un pseudo (3 à 16 caractères) pour ce serveur.", "Choose a handle (3 to 16 characters) for this server.")
        case "busy", "slow", "rate_limit": return l10n.t("Trop de tentatives. Réessaie dans un moment.", "Too many attempts. Try again shortly.")
        case "mail_off", "no_mail", "down" where way == .code && !mails: return l10n.t("Le serveur n'a pas de SMTP configuré : utilise le mot de passe.", "This server has no SMTP configured: use password sign-in.")
        case "not_supported": return l10n.t("Ce serveur ne gère pas les comptes locaux.", "This server does not have local accounts enabled.")
        default: return l10n.t("Connexion impossible sur ce serveur.", "Could not sign in to this server.")
        }
    }
}
