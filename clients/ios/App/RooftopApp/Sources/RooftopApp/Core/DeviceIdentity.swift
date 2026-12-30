import CryptoKit
import Foundation
import Security

/// Per-device ECDSA P-256 identity used to sign Rooftop server WebSocket challenges (`challenge` -> `hello`).
/// Matches `native/crates/rooftop-core/src/identity.rs` byte-for-byte:
/// - Public key exported as uncompressed JWK `{ kty: "EC", crv: "P-256", x, y }` (base64url without padding).
/// - Nonce signature encoded as IEEE P1363 raw 64-byte `(r || s)` base64url without padding.
public final class DeviceIdentity: @unchecked Sendable {
    private static let keychainService = "gg.rooftop.Rooftop.device-identity"
    private static let keychainAccount = "p256-signing-key"

    private let privateKey: P256.Signing.PrivateKey
    public let publicKeyJWK: PublicKeyJWK

    public init(privateKey: P256.Signing.PrivateKey) {
        self.privateKey = privateKey
        let raw = privateKey.publicKey.rawRepresentation // 64 bytes: X (32) || Y (32)
        let x = Base64URL.encode(raw.prefix(32))
        let y = Base64URL.encode(raw.suffix(32))
        self.publicKeyJWK = PublicKeyJWK(kty: "EC", crv: "P-256", x: x, y: y)
    }

    public static func generateEphemeral() -> DeviceIdentity {
        DeviceIdentity(privateKey: P256.Signing.PrivateKey())
    }

    public static func loadOrCreate() -> DeviceIdentity {
        if let raw = readKeychainData(service: keychainService, account: keychainAccount),
           let key = try? P256.Signing.PrivateKey(rawRepresentation: raw) {
            return DeviceIdentity(privateKey: key)
        }
        let fresh = P256.Signing.PrivateKey()
        _ = writeKeychainData(fresh.rawRepresentation, service: keychainService, account: keychainAccount)
        return DeviceIdentity(privateKey: fresh)
    }

    /// Sign a challenge nonce into IEEE P1363 raw `(r || s)` base64url format.
    public func signNonce(_ nonce: String) throws -> String {
        let sig = try privateKey.signature(for: Data(nonce.utf8))
        return Base64URL.encode(sig.rawRepresentation)
    }

    /// Verify a base64url raw `(r || s)` signature against this identity's public key.
    public func verifyNonce(_ nonce: String, signatureBase64URL: String) -> Bool {
        guard let rawSig = Base64URL.decode(signatureBase64URL),
              let sig = try? P256.Signing.ECDSASignature(rawRepresentation: rawSig)
        else {
            return false
        }
        return privateKey.publicKey.isValidSignature(sig, for: Data(nonce.utf8))
    }

    // MARK: - Keychain Helpers

    static func readKeychainData(service: String, account: String) -> Data? {
        lookUpKeychain(service: service, account: account).data
    }

    /// `locked`: there may be something, but iOS gives nothing before the phone is unlocked once after it started.
    /// `status` tells nothing there (`errSecItemNotFound`) from a Keychain that did not answer.
    static func lookUpKeychain(service: String, account: String) -> (data: Data?, locked: Bool, status: OSStatus) {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        guard status == errSecSuccess else { return (nil, status == errSecInteractionNotAllowed, status) }
        return (item as? Data, false, status)
    }

    @discardableResult
    static func writeKeychainData(_ data: Data, service: String, account: String) -> Bool {
        writeKeychainDataStatus(data, service: service, account: account) == errSecSuccess
    }

    static func writeKeychainDataStatus(_ data: Data, service: String, account: String) -> OSStatus {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
        let attributes: [String: Any] = [
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        ]
        let updateStatus = SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
        if updateStatus == errSecSuccess || updateStatus == errSecInteractionNotAllowed {
            return updateStatus
        }
        var addQuery = query
        for (k, v) in attributes {
            addQuery[k] = v
        }
        return SecItemAdd(addQuery as CFDictionary, nil)
    }

    /// The names of what is kept for this service, nil when the Keychain does not answer.
    static func keychainAccounts(service: String) -> [String]? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecReturnAttributes as String: true,
            kSecMatchLimit as String: kSecMatchLimitAll,
        ]
        var found: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &found)
        if status == errSecItemNotFound { return [] }
        guard status == errSecSuccess, let items = found as? [[String: Any]] else { return nil }
        return items.compactMap { $0[kSecAttrAccount as String] as? String }
    }

    static func deleteKeychainData(service: String, account: String) {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
        SecItemDelete(query as CFDictionary)
    }
}

public enum Base64URL {
    public static func encode(_ data: Data) -> String {
        data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    public static func decode(_ string: String) -> Data? {
        var b64 = string
            .replacingOccurrences(of: "-", with: "+")
            .replacingOccurrences(of: "_", with: "/")
        let rem = b64.count % 4
        if rem > 0 {
            b64 += String(repeating: "=", count: 4 - rem)
        }
        return Data(base64Encoded: b64)
    }
}
