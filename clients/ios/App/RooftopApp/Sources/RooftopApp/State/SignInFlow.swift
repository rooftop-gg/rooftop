import Foundation

/// What the sign-in knows without a screen: the code as it is typed, the name the server takes, the address with a slip in it.
/// The web and the desktop keep the same rules (`shared/sign-in.ts`, `shared/email-typo.ts`).
enum SignIn {
    static let codeLength = 6
    /// The longest name an account takes: `PSEUDO_RE`, on the server, refuses the next letter.
    static let pseudoMax = 16

    /// The digits to show once the field holds `raw`. A full code takes no more, but after a refusal the next digit
    /// starts a new one: nobody has to clear the six by hand. It takes the refused code itself, not whether the field is
    /// refused: a second digit typed before the screen is drawn again is judged right.
    static func nextCode(before: String, raw: String, refusedCode: String) -> String {
        let digits = raw.filter { $0.isASCII && $0.isNumber }
        let again = !before.isEmpty && before == refusedCode && digits.count > before.count && digits.hasPrefix(before)
        return String((again ? String(digits.dropFirst(before.count)) : digits).prefix(codeLength))
    }

    /// Normalizes fullwidth IME punctuation (`＠`, `．`, `。`), spaces around `@`, and trailing dots on an email input.
    static func normalizeEmail(_ raw: String) -> String {
        var s = raw
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: "\u{FF20}", with: "@")
            .replacingOccurrences(of: "\u{FF0E}", with: ".")
            .replacingOccurrences(of: "\u{3002}", with: ".")
            .lowercased()
        if let at = s.firstIndex(of: "@") {
            let left = s[..<at].trimmingCharacters(in: .whitespaces)
            let right = s[s.index(after: at)...].trimmingCharacters(in: .whitespaces)
            s = "\(left)@\(right)"
        }
        while s.hasSuffix(".") { s.removeLast() }
        return s
    }

    /// Matches server `isValidEmail` so iOS catches malformed addresses inline instead of sending failing OTP requests.
    static func emailFits(_ raw: String) -> Bool {
        let email = normalizeEmail(raw)
        guard !email.isEmpty, email.count <= 254 else { return false }
        let parts = email.split(separator: "@", omittingEmptySubsequences: false).map(String.init)
        guard parts.count == 2 else { return false }
        let (local, domain) = (parts[0], parts[1])
        guard !local.isEmpty, local.count <= 64,
              !local.hasPrefix("."), !local.hasSuffix("."), !local.contains(".."),
              local.range(of: "^[a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}$", options: .regularExpression) != nil else {
            return false
        }
        guard domain.count <= 253, !domain.hasPrefix("."), !domain.hasSuffix("."), !domain.contains("..") else {
            return false
        }
        let labels = domain.split(separator: ".", omittingEmptySubsequences: false).map(String.init)
        guard labels.count >= 2, let tld = labels.last else { return false }
        guard tld.range(of: "^(?:[a-z]{2,63}|xn--[a-z0-9]{2,59})$", options: .regularExpression) != nil else {
            return false
        }
        return labels.allSatisfy {
            $0.range(of: "^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$", options: .regularExpression) != nil
        }
    }

    /// Rejects mixed Latin/Cyrillic/Greek homoglyph combinations while allowing single-script and Latin+CJK handles.
    static func hasConfusableMixedScripts(_ name: String) -> Bool {
        var latin = false
        var cyrillic = false
        var greek = false
        for scalar in name.unicodeScalars {
            let v = scalar.value
            if (0x0041...0x005A).contains(v) || (0x0061...0x007A).contains(v)
                || (0x00C0...0x024F).contains(v) || (0x1E00...0x1EFF).contains(v) {
                latin = true
            } else if (0x0400...0x052F).contains(v) {
                cyrillic = true
            } else if (0x0370...0x03FF).contains(v) {
                greek = true
            }
        }
        return (latin && cyrillic) || (latin && greek) || (cyrillic && greek)
    }

    /// Whether the server would take this name: 3 to 16 Unicode letters/digits plus `_ . -`, without mixed-script spoofing.
    static func pseudoFits(_ name: String) -> Bool {
        let clean = name.trimmingCharacters(in: .whitespacesAndNewlines).precomposedStringWithCanonicalMapping
        return clean.range(of: #"^[\p{L}\p{N}][\p{L}\p{N}_.-]{2,\#(pseudoMax - 1)}$"#, options: .regularExpression) != nil
            && !hasConfusableMixedScripts(clean)
    }

    /// The address meant, when its domain is a slip on a common one.
    static func emailFix(_ raw: String) -> String? {
        let clean = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let parts = clean.split(separator: "@", omittingEmptySubsequences: false).map(String.init)
        guard parts.count == 2, !parts[0].isEmpty else { return nil }
        let domain = parts[1]
        guard domain.contains("."), !majorDomains.contains(domain), !otherDomains.contains(domain) else { return nil }
        if let exact = typos[domain] { return "\(parts[0])@\(exact)" }
        guard domain.count >= 6, let (name, end) = cut(domain), name.count >= 4, !end.isEmpty else { return nil }
        for target in majorDomains where target.count >= 7 {
            guard let (theirs, theirEnd) = cut(target), theirEnd == end, oneSlip(name, theirs) else { continue }
            return "\(parts[0])@\(target)"
        }
        return nil
    }

    private static func cut(_ domain: String) -> (String, String)? {
        guard let dot = domain.firstIndex(of: "."), dot != domain.startIndex else { return nil }
        return (String(domain[..<dot]), String(domain[domain.index(after: dot)...]))
    }

    /// One letter changed, added, missing, or two neighbours swapped.
    private static func oneSlip(_ a: String, _ b: String) -> Bool {
        let (a, b) = (Array(a), Array(b))
        if a.count == b.count {
            let off = a.indices.filter { a[$0] != b[$0] }
            if off.count == 1 { return true }
            return off.count == 2 && off[1] == off[0] + 1 && a[off[0]] == b[off[1]] && a[off[1]] == b[off[0]]
        }
        let (short, long) = a.count < b.count ? (a, b) : (b, a)
        guard long.count == short.count + 1 else { return false }
        let same = zip(short, long).prefix { $0 == $1 }.count
        return Array(short[same...]) == Array(long[(same + 1)...])
    }

    private static let typos: [String: String] = [
        "gmial.com": "gmail.com", "gamil.com": "gmail.com", "gmal.com": "gmail.com", "gnail.com": "gmail.com",
        "gmaill.com": "gmail.com", "gmai.com": "gmail.com", "gmaul.com": "gmail.com", "gmil.com": "gmail.com",
        "gimail.com": "gmail.com", "gmail.co": "gmail.com", "gmail.con": "gmail.com", "gmail.cm": "gmail.com",
        "gmail.om": "gmail.com", "gmail.cim": "gmail.com", "gmail.fr": "gmail.com", "gmail.cpm": "gmail.com",
        "outlok.com": "outlook.com", "outllok.com": "outlook.com", "outloo.com": "outlook.com",
        "outloook.com": "outlook.com", "outlook.con": "outlook.com", "outlook.co": "outlook.com",
        "outlook.cm": "outlook.com", "outlok.fr": "outlook.fr", "outlok.jp": "outlook.jp",
        "hotmial.com": "hotmail.com", "hotmal.com": "hotmail.com", "hotamil.com": "hotmail.com",
        "hotmaill.com": "hotmail.com", "hotmail.con": "hotmail.com", "hotmail.co": "hotmail.com",
        "hotmial.fr": "hotmail.fr", "hotmal.fr": "hotmail.fr", "live.con": "live.com", "iclod.com": "icloud.com",
        "icoud.com": "icloud.com", "iclould.com": "icloud.com", "icluod.com": "icloud.com",
        "icloud.con": "icloud.com", "icloud.co": "icloud.com", "protonmial.com": "protonmail.com",
        "protonmal.com": "protonmail.com", "protonmail.con": "protonmail.com", "proton.em": "proton.me",
        "protn.me": "proton.me", "yaho.com": "yahoo.com", "yahooo.com": "yahoo.com", "yhoo.com": "yahoo.com",
        "yahoo.con": "yahoo.com", "yaho.fr": "yahoo.fr", "yahoo.co.j": "yahoo.co.jp", "yaho.co.jp": "yahoo.co.jp",
        "orang.fr": "orange.fr", "ornage.fr": "orange.fr", "wanado.fr": "wanadoo.fr", "lapost.net": "laposte.net",
        "free.f": "free.fr", "navre.com": "naver.com", "naver.con": "naver.com", "qq.con": "qq.com",
        "qq.cm": "qq.com",
    ]

    private static let majorDomains = [
        "gmail.com", "outlook.com", "outlook.fr", "outlook.jp", "hotmail.com", "hotmail.fr", "icloud.com",
        "proton.me", "protonmail.com", "yahoo.com", "yahoo.fr", "yahoo.co.jp", "naver.com", "orange.fr",
        "wanadoo.fr", "laposte.net", "free.fr", "sfr.fr", "live.com", "live.fr", "qq.com", "163.com", "web.de",
        "gmx.de", "t-online.de",
    ]

    /// Real domains one letter away from a common one: left alone.
    private static let otherDomains: Set<String> = [
        "mail.com", "ymail.com", "email.com", "gmx.com", "gmx.net", "gmx.fr", "gmx.at", "gmx.ch", "msn.com",
        "me.com", "mac.com", "pm.me", "inbox.com", "fastmail.com", "hey.com", "aol.com", "zoho.com", "mail.ru",
        "yandex.ru", "yandex.com", "googlemail.com", "hotmail.co.uk", "outlook.de", "outlook.es", "yahoo.de",
        "yahoo.es", "yahoo.co.uk", "live.de", "live.co.uk", "live.jp", "icloud.fr", "126.com", "sina.com",
        "foxmail.com",
    ]
}

/// Why a step of the sign-in did not go through. The server answers with one word (« wrong », « taken »): it is read here,
/// and said in the words of the app, never shown as it came.
struct SignInRefusal: Error, Equatable {
    /// What was asked: the same silence does not read the same at each step.
    enum Asked { case email, code, name }
    enum Trouble { case badEmail, disposable, noMail, notAccepted, wrong, expired, tooManyTries, busy, taken, reserved, chars, signedOut, down }

    var trouble: Trouble
    var asked: Asked
    var attemptsLeft: Int?
    var retryAfter: Int?

    init(_ trouble: Trouble, _ asked: Asked, attemptsLeft: Int? = nil, retryAfter: Int? = nil) {
        self.trouble = trouble
        self.asked = asked
        self.attemptsLeft = attemptsLeft
        self.retryAfter = retryAfter
    }

    /// What the server answered.
    init(_ asked: Asked, status: Int, data: Data) {
        let answer = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
        self.init(Self.trouble(asked, status: status, error: answer["error"] as? String, code: answer["code"] as? String), asked,
                  attemptsLeft: answer["attemptsLeft"] as? Int, retryAfter: answer["retryAfter"] as? Int)
    }

    /// Whatever stopped the call: an answer of the server already read, or no answer at all.
    init(_ asked: Asked, _ error: Error) {
        switch error {
        case let refusal as SignInRefusal: self = refusal
        case RooftopAPIError.authChanged where asked == .name, RooftopAPIError.unauthorized where asked == .name: self.init(.signedOut, asked)
        default: self.init(.down, asked)
        }
    }

    private static func trouble(_ asked: Asked, status: Int, error: String?, code: String?) -> Trouble {
        if error == "expired" || code == "OTP_EXPIRED" { return .expired }
        if error == "max_attempts" { return .tooManyTries }
        if status == 429 || error == "busy" { return .busy }
        switch (asked, error) {
        case (.email, "disposable"?): return .disposable
        case (.email, "no_mx"?): return .noMail
        case (.email, "invalid"?): return .notAccepted
        case (.name, "taken"?): return .taken
        case (.name, "reserved"?): return .reserved
        case (.name, "chars"?): return .chars
        case (.name, _) where status == 401: return .signedOut
        case (.code, _) where (400..<500).contains(status): return .wrong
        default: return .down
        }
    }

    /// A code the server knows to be wrong is not sent twice; one it never heard can be.
    var endsTheCode: Bool { [.wrong, .expired, .tooManyTries].contains(trouble) }

    func why(_ l10n: L10n) -> String {
        switch trouble {
        case .badEmail: return l10n.t("Adresse e-mail invalide.", "Invalid email address.")
        case .disposable: return l10n.t("Les adresses jetables ou alias ne sont pas acceptées. Utilise une adresse personnelle (Gmail, Outlook, iCloud, Proton...).", "Disposable or alias email providers are not accepted. Use a personal address (Gmail, Outlook, iCloud, Proton...).")
        case .noMail: return l10n.t("Ce domaine ne peut pas recevoir d'e-mails. Vérifie l'orthographe de ton adresse.", "This email domain cannot receive mail. Check the spelling of your address.")
        case .notAccepted: return l10n.t("Cette adresse e-mail n'est pas acceptée. Vérifie-la ou utilise une adresse personnelle (Gmail, Outlook, iCloud, Proton...).", "This email address was not accepted. Check it or use a personal address (Gmail, Outlook, iCloud, Proton...).")
        case .wrong:
            // The count says something near the end only: before, it is noise.
            if attemptsLeft == 1 { return l10n.t("Ce code ne marche pas (1 essai restant).", "This code does not work (1 try left).") }
            if attemptsLeft == 2 { return l10n.t("Ce code ne marche pas ({0} essais restants).", "This code does not work ({0} tries left).").replacingOccurrences(of: "{0}", with: "2") }
            return l10n.t("Code incorrect.", "Invalid code.")
        case .expired: return l10n.t("Ce code a expiré. Demande un nouveau code.", "This code expired. Request a new code.")
        case .tooManyTries: return l10n.t("Trop d'essais pour ce code. Demande un nouveau code.", "Too many tries for this code. Request a new code.")
        case .taken: return l10n.t("Ce pseudo est déjà pris.", "This name is taken.")
        case .reserved: return l10n.t("Ce pseudo est réservé.", "This name is reserved.")
        case .chars: return l10n.t("3 à 16 lettres, chiffres, _ . -", "3 to 16 letters, digits, _ . -")
        case .signedOut: return l10n.t("Session expirée, reconnecte-toi.", "Session expired, please sign in again.")
        case .busy:
            guard asked == .email else { return l10n.t("Trop de tentatives, attends un instant.", "Too many attempts, please wait.") }
            if let retryAfter, retryAfter > 0 {
                return l10n.t("Patiente {0} s avant de redemander un code.", "Please wait {0}s before requesting a new code.").replacingOccurrences(of: "{0}", with: String(retryAfter))
            }
            return l10n.t("Trop de tentatives : attends quelques minutes avant de redemander un code.", "Too many attempts: wait a few minutes before requesting a new code.")
        case .down:
            switch asked {
            case .email: return l10n.t("Impossible d'envoyer le code pour l'instant. Vérifie ta connexion et réessaie.", "Unable to send the code right now. Check your connection and try again.")
            case .code: return l10n.t("Connexion impossible, réessaie.", "Sign-in failed, please retry.")
            case .name: return l10n.t("Impossible de valider ce pseudo, réessaie.", "Could not save handle, please retry.")
            }
        }
    }
}
