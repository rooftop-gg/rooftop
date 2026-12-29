import Foundation
import Security

/// What closes what Apple carries. Made once on this phone, in a keychain the app and its notification extension share,
/// readable after the first unlock: a notification arrives on a locked phone too. Falls back to the app's own keychain
/// if the shared access group is ever unavailable so device registration never fails silently.
enum PushKey {
    private static var sharedAccessGroup: String? {
        guard let raw = Bundle.main.object(forInfoDictionaryKey: "AppIdentifierPrefix") as? String else { return nil }
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, !trimmed.contains("$(") else { return nil }
        let team = trimmed.hasSuffix(".") ? String(trimmed.dropLast()) : trimmed
        guard team.count == 10, team.unicodeScalars.allSatisfy({ ($0 >= "A" && $0 <= "Z") || ($0 >= "0" && $0 <= "9") }) else { return nil }
        return "\(team).gg.rooftop.shared"
    }

    private static func sharedPlace(account: String) -> [String: Any]? {
        guard let group = sharedAccessGroup else { return nil }
        return [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "gg.rooftop.push",
            kSecAttrAccount as String: account,
            kSecAttrAccessGroup as String: group,
            kSecUseDataProtectionKeychain as String: true,
        ]
    }

    private static func localPlace(account: String) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "gg.rooftop.push",
            kSecAttrAccount as String: account,
        ]
    }

    private static func readFrom(_ base: [String: Any]) -> Data? {
        var found: CFTypeRef?
        var query = base
        query[kSecReturnData as String] = true
        return SecItemCopyMatching(query as CFDictionary, &found) == errSecSuccess ? found as? Data : nil
    }

    private static func writeTo(_ base: [String: Any], key: Data) -> Bool {
        // Non-destructive atomic update: migrate existing items in-place to ThisDeviceOnly without
        // ever deleting a live push key before replacement succeeds.
        let attrs: [String: Any] = [
            kSecValueData as String: key,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        ]
        let updated = SecItemUpdate(base as CFDictionary, attrs as CFDictionary)
        if updated == errSecSuccess { return true }
        if updated != errSecItemNotFound { return false }
        var item = base
        item[kSecValueData as String] = key
        item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let status = SecItemAdd(item as CFDictionary, nil)
        return status == errSecSuccess || status == errSecDuplicateItem
    }

    static func read() -> Data? {
        if let shared = sharedPlace(account: "key"), let data = readFrom(shared) { return data }
        return readFrom(localPlace(account: "key"))
    }

    static func readFrontURL() -> String? {
        let data: Data? = {
            if let shared = sharedPlace(account: "front_url"), let d = readFrom(shared) { return d }
            return readFrom(localPlace(account: "front_url"))
        }()
        guard let data, let raw = String(data: data, encoding: .utf8) else { return nil }
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines).trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard trimmed.hasPrefix("https://"), let parsed = URL(string: trimmed), parsed.host?.isEmpty == false else { return nil }
        return trimmed
    }

    static func make() -> Data? {
        let shared = sharedPlace(account: "key")
        let local = localPlace(account: "key")
        if let shared, let existing = readFrom(shared) {
            // Re-seal existing key under ThisDeviceOnly so it is excluded from device backups.
            _ = writeTo(shared, key: existing)
            return existing
        }
        // Migrate an existing app-local key into the shared keychain access group so Notify.appex can decrypt pushes.
        if let existing = readFrom(local) {
            if let shared { _ = writeTo(shared, key: existing) }
            _ = writeTo(local, key: existing)
            return existing
        }
        var made = Data(count: 32)
        let random = made.withUnsafeMutableBytes { SecRandomCopyBytes(kSecRandomDefault, 32, $0.baseAddress!) }
        guard random == errSecSuccess else { return nil }
        if let shared, writeTo(shared, key: made) { return made }
        if writeTo(local, key: made) { return made }
        return nil
    }
}
