import AuthenticationServices
import Foundation
import UIKit

public struct PasskeyLoginOptions: Decodable, Sendable {
    public let challenge: String
    public let rpId: String
}

public struct PasskeyRegisterOptions: Decodable, Sendable {
    public let challenge: String
    public let rpId: String
    public let userId: String
    public let userName: String
    public let displayName: String?
    public let excludeIds: [String]?
}

public struct PasskeyAssertionPayload: Sendable {
    public let id: String
    public let authenticatorData: String
    public let clientDataJSON: String
    public let signature: String
}

public struct PasskeyRegistrationPayload: Sendable {
    public let id: String
    public let attestationObject: String
    public let clientDataJSON: String
    public let label: String
}

public struct AccountPasskeyInfo: Decodable, Identifiable, Equatable, Sendable {
    public let id: String
    public let label: String
    public let createdAt: Double
    public let lastUsedAt: Double?
}

public enum PasskeyError: LocalizedError, Equatable {
    case cancelled
    case invalidChallenge
    case missingAttestation
    case unexpectedCredential
    case failed(String)

    public var errorDescription: String? {
        switch self {
        case .cancelled:
            return nil
        case .invalidChallenge:
            return "Invalid passkey challenge."
        case .missingAttestation:
            return "Missing passkey attestation."
        case .unexpectedCredential:
            return "Unexpected passkey credential."
        case .failed(let message):
            return message
        }
    }
}

public extension Data {
    /// Decodes an unpadded or padded RFC 4648 base64url string.
    init?(base64URLEncoded string: String) {
        var b64 = string
            .replacingOccurrences(of: "-", with: "+")
            .replacingOccurrences(of: "_", with: "/")
        let rem = b64.count % 4
        if rem > 0 {
            b64.append(String(repeating: "=", count: 4 - rem))
        }
        self.init(base64Encoded: b64)
    }

    /// Encodes bytes as unpadded RFC 4648 base64url.
    func base64URLEncodedString() -> String {
        base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }
}

/// Native iOS WebAuthn / Passkey coordinator using `AuthenticationServices`.
/// Requires `webcredentials:rooftop.gg` in entitlements + live AASA on `rooftop.gg`.
@MainActor
public final class PasskeyManager: NSObject, ASAuthorizationControllerDelegate, ASAuthorizationControllerPresentationContextProviding {
    public static let shared = PasskeyManager()

    private var assertionContinuation: CheckedContinuation<PasskeyAssertionPayload, Error>?
    private var registrationContinuation: CheckedContinuation<PasskeyRegistrationPayload, Error>?
    private var activeController: ASAuthorizationController?

    private override init() {
        super.init()
    }

    public func signIn(options: PasskeyLoginOptions) async throws -> PasskeyAssertionPayload {
        guard let challengeData = Data(base64URLEncoded: options.challenge) else {
            throw PasskeyError.invalidChallenge
        }
        let provider = ASAuthorizationPlatformPublicKeyCredentialProvider(relyingPartyIdentifier: options.rpId)
        let request = provider.createCredentialAssertionRequest(challenge: challengeData)
        return try await withCheckedThrowingContinuation { cont in
            cancelPending()
            self.assertionContinuation = cont
            let controller = ASAuthorizationController(authorizationRequests: [request])
            controller.delegate = self
            controller.presentationContextProvider = self
            self.activeController = controller
            controller.performRequests()
        }
    }

    public func register(options: PasskeyRegisterOptions) async throws -> PasskeyRegistrationPayload {
        guard let challengeData = Data(base64URLEncoded: options.challenge) else {
            throw PasskeyError.invalidChallenge
        }
        let userIDData = Data(options.userId.utf8)
        let provider = ASAuthorizationPlatformPublicKeyCredentialProvider(relyingPartyIdentifier: options.rpId)
        let request = provider.createCredentialRegistrationRequest(
            challenge: challengeData,
            name: options.userName,
            userID: userIDData
        )
        if #available(iOS 17.4, *), let exclude = options.excludeIds, !exclude.isEmpty {
            request.excludedCredentials = exclude.compactMap { idStr in
                guard let raw = Data(base64URLEncoded: idStr) else { return nil }
                return ASAuthorizationPlatformPublicKeyCredentialDescriptor(credentialID: raw)
            }
        }
        return try await withCheckedThrowingContinuation { cont in
            cancelPending()
            self.registrationContinuation = cont
            let controller = ASAuthorizationController(authorizationRequests: [request])
            controller.delegate = self
            controller.presentationContextProvider = self
            self.activeController = controller
            controller.performRequests()
        }
    }

    private func cancelPending() {
        if let c = assertionContinuation {
            assertionContinuation = nil
            c.resume(throwing: PasskeyError.cancelled)
        }
        if let c = registrationContinuation {
            registrationContinuation = nil
            c.resume(throwing: PasskeyError.cancelled)
        }
        activeController = nil
    }

    public func presentationAnchor(for controller: ASAuthorizationController) -> ASPresentationAnchor {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        if let keyWindow = scenes.flatMap(\.windows).first(where: \.isKeyWindow) {
            return keyWindow
        }
        if let anyWindow = scenes.flatMap(\.windows).first {
            return anyWindow
        }
        return UIWindow()
    }

    public func authorizationController(
        controller: ASAuthorizationController,
        didCompleteWithAuthorization authorization: ASAuthorization
    ) {
        activeController = nil
        if let cont = assertionContinuation {
            assertionContinuation = nil
            guard let cred = authorization.credential as? ASAuthorizationPlatformPublicKeyCredentialAssertion,
                  let authData = cred.rawAuthenticatorData,
                  let signature = cred.signature else {
                cont.resume(throwing: PasskeyError.unexpectedCredential)
                return
            }
            cont.resume(returning: PasskeyAssertionPayload(
                id: cred.credentialID.base64URLEncodedString(),
                authenticatorData: authData.base64URLEncodedString(),
                clientDataJSON: cred.rawClientDataJSON.base64URLEncodedString(),
                signature: signature.base64URLEncodedString()
            ))
            return
        }
        if let cont = registrationContinuation {
            registrationContinuation = nil
            guard let cred = authorization.credential as? ASAuthorizationPlatformPublicKeyCredentialRegistration else {
                cont.resume(throwing: PasskeyError.unexpectedCredential)
                return
            }
            guard let att = cred.rawAttestationObject else {
                cont.resume(throwing: PasskeyError.missingAttestation)
                return
            }
            let deviceLabel = UIDevice.current.name.trimmingCharacters(in: .whitespacesAndNewlines)
            let label = deviceLabel.isEmpty ? UIDevice.current.model : deviceLabel
            cont.resume(returning: PasskeyRegistrationPayload(
                id: cred.credentialID.base64URLEncodedString(),
                attestationObject: att.base64URLEncodedString(),
                clientDataJSON: cred.rawClientDataJSON.base64URLEncodedString(),
                label: label
            ))
        }
    }

    public func authorizationController(
        controller: ASAuthorizationController,
        didCompleteWithError error: Error
    ) {
        activeController = nil
        let mapped: Error
        if let authErr = error as? ASAuthorizationError,
           authErr.code == .canceled || authErr.code == .unknown {
            mapped = PasskeyError.cancelled
        } else {
            mapped = PasskeyError.failed(error.localizedDescription)
        }
        if let cont = assertionContinuation {
            assertionContinuation = nil
            cont.resume(throwing: mapped)
        }
        if let cont = registrationContinuation {
            registrationContinuation = nil
            cont.resume(throwing: mapped)
        }
    }
}
