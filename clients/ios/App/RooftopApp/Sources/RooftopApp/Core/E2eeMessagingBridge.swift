import Foundation
import RooftopCryptoFFI

public enum E2eeCryptoError: LocalizedError, Sendable {
    case ffi(String)

    public var errorDescription: String? {
        switch self {
        case .ffi(let msg): return msg
        }
    }
}

public struct E2eeEnvelope: Codable, Equatable, Sendable {
    public let v: Int
    public let suite: String
    public let epoch: UInt64
    public let senderDevice: String
    public let ivB64: String
    public let ctB64: String
    public let sigB64: String

    enum CodingKeys: String, CodingKey {
        case v, suite, epoch
        case senderDevice = "sender_device"
        case ivB64 = "iv_b64"
        case ctB64 = "ct_b64"
        case sigB64 = "sig_b64"
    }

    public func toDictionary() -> [String: Any] {
        [
            "v": v,
            "suite": suite,
            "epoch": epoch,
            "sender_device": senderDevice,
            "iv_b64": ivB64,
            "ct_b64": ctB64,
            "sig_b64": sigB64,
        ]
    }
}

public struct E2eeAttachmentDescriptor: Codable, Equatable, Sendable {
    public var id: String
    public let keyB64: String
    public let ivB64: String
    public let sha256Hex: String
    public let name: String
    public let mime: String
    public let size: UInt64
    public let width: UInt32?
    public let height: UInt32?
    public let spoiler: Bool?
    public let alt: String?

    enum CodingKeys: String, CodingKey {
        case id, name, mime, size, width, height, spoiler, alt
        case keyB64 = "key_b64"
        case ivB64 = "iv_b64"
        case sha256Hex = "sha256_hex"
    }

    public init(
        id: String,
        keyB64: String,
        ivB64: String,
        sha256Hex: String,
        name: String,
        mime: String,
        size: UInt64,
        width: UInt32? = nil,
        height: UInt32? = nil,
        spoiler: Bool? = nil,
        alt: String? = nil
    ) {
        self.id = id
        self.keyB64 = keyB64
        self.ivB64 = ivB64
        self.sha256Hex = sha256Hex
        self.name = name
        self.mime = mime
        self.size = size
        self.width = width
        self.height = height
        self.spoiler = spoiler
        self.alt = alt
    }

    /// The same file with what one says of it: sealed with the message, the server never reads it.
    func saying(alt: String?, spoiler: Bool?) -> Self {
        .init(id: id, keyB64: keyB64, ivB64: ivB64, sha256Hex: sha256Hex, name: name, mime: mime, size: size, width: width, height: height, spoiler: spoiler, alt: alt)
    }
}

public struct E2eeEncryptedAttachment: Codable, Equatable, Sendable {
    public let ciphertextB64: String
    public let keyB64: String
    public let ivB64: String
    public let sha256Hex: String
    public let plaintextSize: UInt64

    enum CodingKeys: String, CodingKey {
        case ciphertextB64 = "ciphertext_b64"
        case keyB64 = "key_b64"
        case ivB64 = "iv_b64"
        case sha256Hex = "sha256_hex"
        case plaintextSize = "plaintext_size"
    }
}

public struct E2eeSessionInfo: Codable, Equatable, Sendable {
    public let scope: String
    public let epoch: UInt64
    public let suite: String
    public let safetyCode: String
    public let deviceCount: Int

    enum CodingKeys: String, CodingKey {
        case scope, epoch, suite
        case safetyCode = "safety_code"
        case deviceCount = "device_count"
    }
}

public struct E2eeKtStatus: Codable, Equatable, Sendable {
    public let verified: Bool
    public let treeSize: UInt64
    public let consistencyVerified: Bool
    public let deviceCount: Int
    public let mismatch: String?

    enum CodingKeys: String, CodingKey {
        case verified, mismatch
        case treeSize = "tree_size"
        case consistencyVerified = "consistency_verified"
        case deviceCount = "device_count"
    }
}

public struct E2eeReadySend: Codable, Equatable, Sendable {
    public let target: String
    public let envelope: E2eeEnvelope
    public let fileIds: [String]
    public let reply: UInt64?
    public let nonce: String?
    public let editMsgId: UInt64?

    enum CodingKeys: String, CodingKey {
        case target, envelope, reply, nonce
        case fileIds = "file_ids"
        case editMsgId = "edit_msg_id"
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        target = try c.decode(String.self, forKey: .target)
        envelope = try c.decode(E2eeEnvelope.self, forKey: .envelope)
        fileIds = (try? c.decode([String].self, forKey: .fileIds)) ?? []
        reply = try? c.decodeIfPresent(UInt64.self, forKey: .reply)
        nonce = try? c.decodeIfPresent(String.self, forKey: .nonce)
        editMsgId = try? c.decodeIfPresent(UInt64.self, forKey: .editMsgId)
    }
}

public struct E2eeBlockedError: Codable, Equatable, Sendable {
    public let target: String
    public let nonce: String?
    /// What we report: a fixed word, never an id. A library built before it says nothing.
    public let code: String?
    public let message: String
}

public struct E2eeStepOutcome: Codable, Equatable, Sendable {
    public let outboundOps: [[String: AnyCodable]]
    public let readySends: [E2eeReadySend]
    public let blockedErrors: [E2eeBlockedError]
    public let ktAlerts: [String]
    public let ktCodes: [String]
    public let stateChanged: Bool

    enum CodingKeys: String, CodingKey {
        case outboundOps = "outbound_ops"
        case readySends = "ready_sends"
        case blockedErrors = "blocked_errors"
        case ktAlerts = "kt_alerts"
        case ktCodes = "kt_codes"
        case stateChanged = "state_changed"
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        outboundOps = (try? c.decode([[String: AnyCodable]].self, forKey: .outboundOps)) ?? []
        readySends = (try? c.decode([E2eeReadySend].self, forKey: .readySends)) ?? []
        blockedErrors = (try? c.decode([E2eeBlockedError].self, forKey: .blockedErrors)) ?? []
        ktAlerts = (try? c.decode([String].self, forKey: .ktAlerts)) ?? []
        ktCodes = (try? c.decode([String].self, forKey: .ktCodes)) ?? []
        stateChanged = (try? c.decode(Bool.self, forKey: .stateChanged)) ?? false
    }

    /// What the alerts are about, once each. A library built before `kt_codes` says it in its text only.
    public var ktAlertCodes: [String] {
        let codes = ktCodes.count == ktAlerts.count ? ktCodes : ktAlerts.map { alert in
            if alert.hasPrefix("New device detected") { return "new_device" }
            return alert.contains("E2EE (") ? "proof_refused" : "mismatch"
        }
        var seen = Set<String>()
        return codes.filter { seen.insert($0).inserted }
    }
}

public struct E2eeDecryptResult: Codable, Equatable, Sendable {
    public let ok: Bool
    public let text: String?
    public let attachments: [E2eeAttachmentDescriptor]
    public let unreadableReason: String?
    public let syncOp: [String: AnyCodable]?

    enum CodingKeys: String, CodingKey {
        case ok, text, attachments
        case unreadableReason = "unreadable_reason"
        case syncOp = "sync_op"
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        ok = (try? c.decode(Bool.self, forKey: .ok)) ?? false
        text = try? c.decodeIfPresent(String.self, forKey: .text)
        attachments = (try? c.decode([E2eeAttachmentDescriptor].self, forKey: .attachments)) ?? []
        unreadableReason = try? c.decodeIfPresent(String.self, forKey: .unreadableReason)
        syncOp = try? c.decodeIfPresent([String: AnyCodable].self, forKey: .syncOp)
    }
}

public struct E2eeStatus: Codable, Equatable, Sendable {
    public let vaultState: String
    public let recoveryKey: String?
    public let deviceId: String
    public let session: E2eeSessionInfo?
    public let kt: E2eeKtStatus?

    enum CodingKeys: String, CodingKey {
        case session, kt
        case vaultState = "vault_state"
        case recoveryKey = "recovery_key"
        case deviceId = "device_id"
    }
}

public struct E2eeResetVaultResult: Codable, Equatable, Sendable {
    public let recoveryKey: String
    public let outboundOps: [[String: AnyCodable]]

    enum CodingKeys: String, CodingKey {
        case recoveryKey = "recovery_key"
        case outboundOps = "outbound_ops"
    }
}

public struct E2eeSignedToggle: Codable, Equatable, Sendable {
    public let deviceId: String
    public let sigB64: String

    enum CodingKeys: String, CodingKey {
        case deviceId = "device_id"
        case sigB64 = "sig_b64"
    }
}

/// Thread-safe Swift bridge around `rooftop-crypto`'s shared persistent Post-Quantum OpenMLS X-Wing
/// messaging engine (`MobileE2eeEngine`), matching Desktop & Web byte-for-byte.
public final class E2eeEngine: @unchecked Sendable {
    private var handle: OpaquePointer?
    private let lock = NSLock()

    public let origin: String
    public let ownerID: String
    public let withVault: Bool

    public init(
        origin: String,
        ownerID: String,
        storageDir: String,
        devicePrefix: String = "ios",
        withVault: Bool = true,
        storageKeyB64: String? = nil
    ) throws {
        self.origin = origin
        self.ownerID = ownerID
        self.withVault = withVault
        var errPtr: UnsafeMutablePointer<CChar>? = nil
        let raw: OpaquePointer? = origin.withCString { origPtr in
            ownerID.withCString { ownerPtr in
                storageDir.withCString { dirPtr in
                    devicePrefix.withCString { prefPtr in
                        if let keyB64 = storageKeyB64, !keyB64.isEmpty {
                            return keyB64.withCString { keyPtr in
                                rooftop_e2ee_engine_open_sealed(
                                    origPtr,
                                    ownerPtr,
                                    dirPtr,
                                    prefPtr,
                                    withVault ? 1 : 0,
                                    keyPtr,
                                    &errPtr
                                )
                            }
                        } else {
                            return rooftop_e2ee_engine_open(
                                origPtr,
                                ownerPtr,
                                dirPtr,
                                prefPtr,
                                withVault ? 1 : 0,
                                &errPtr
                            )
                        }
                    }
                }
            }
        }
        if let raw {
            self.handle = raw
        } else {
            let errMsg = Self.takeErrorString(errPtr) ?? "Failed to initialize E2eeEngine"
            throw E2eeCryptoError.ffi(errMsg)
        }
    }

    deinit {
        lock.lock()
        let h = handle
        handle = nil
        lock.unlock()
        if let h {
            rooftop_e2ee_engine_free(h)
        }
    }

    public func onConnected() throws -> [[String: AnyCodable]] {
        try withHandle { h in
            try Self.decodeResult(rooftop_e2ee_engine_on_connected(h), as: [[String: AnyCodable]].self)
        }
    }

    public func handleServerOp(_ op: [String: Any]) throws -> E2eeStepOutcome {
        let data = try JSONSerialization.data(withJSONObject: op)
        guard let jsonStr = String(data: data, encoding: .utf8) else {
            throw E2eeCryptoError.ffi("Failed to encode server op JSON")
        }
        return try withHandle { h in
            try jsonStr.withCString { ptr in
                try Self.decodeResult(rooftop_e2ee_engine_handle_server_op(h, ptr), as: E2eeStepOutcome.self)
            }
        }
    }

    public func enqueueSend(
        isDM: Bool,
        target: String,
        text: String,
        attachments: [E2eeAttachmentDescriptor] = [],
        fileIds: [String] = [],
        reply: Int64? = nil,
        nonce: String? = nil,
        editMsgID: Int64? = nil
    ) throws -> E2eeStepOutcome {
        struct EnqueueReq: Encodable {
            let is_dm: Bool
            let target: String
            let text: String
            let attachments: [E2eeAttachmentDescriptor]
            let file_ids: [String]
            let reply: UInt64?
            let nonce: String?
            let edit_msg_id: UInt64?
        }
        let req = EnqueueReq(
            is_dm: isDM,
            target: target,
            text: text,
            attachments: attachments,
            file_ids: fileIds,
            reply: reply.map { UInt64(max(0, $0)) },
            nonce: nonce,
            edit_msg_id: editMsgID.map { UInt64(max(0, $0)) }
        )
        let data = try JSONEncoder().encode(req)
        guard let jsonStr = String(data: data, encoding: .utf8) else {
            throw E2eeCryptoError.ffi("Failed to encode enqueue_send JSON")
        }
        return try withHandle { h in
            try jsonStr.withCString { ptr in
                try Self.decodeResult(rooftop_e2ee_engine_enqueue_send(h, ptr), as: E2eeStepOutcome.self)
            }
        }
    }

    public func requestDeviceSync(isDM: Bool, target: String) throws -> [String: AnyCodable]? {
        try withHandle { h in
            try target.withCString { ptr in
                try Self.decodeOptionalResult(rooftop_e2ee_engine_request_device_sync(h, isDM ? 1 : 0, ptr), as: [String: AnyCodable].self)
            }
        }
    }

    public func decryptEnvelope(
        isDM: Bool,
        target: String,
        senderID: String,
        envelope: [String: Any],
        msgID: Int64,
        isLive: Bool = false,
        isEdit: Bool = false
    ) throws -> E2eeDecryptResult {
        let reqObj: [String: Any] = [
            "is_dm": isDM,
            "target": target,
            "sender_id": senderID,
            "envelope": envelope,
            "msg_id": max(0, msgID),
            "is_live": isLive,
            "is_edit": isEdit,
        ]
        let data = try JSONSerialization.data(withJSONObject: reqObj)
        guard let jsonStr = String(data: data, encoding: .utf8) else {
            throw E2eeCryptoError.ffi("Failed to encode decrypt_envelope JSON")
        }
        return try withHandle { h in
            try jsonStr.withCString { ptr in
                try Self.decodeResult(rooftop_e2ee_engine_decrypt_envelope(h, ptr), as: E2eeDecryptResult.self)
            }
        }
    }

    public func signDmToggle(target: String, enabled: Bool, ts: UInt64) throws -> E2eeSignedToggle {
        try withHandle { h in
            try target.withCString { targetPtr in
                try Self.decodeResult(
                    rooftop_e2ee_engine_sign_dm_toggle(h, targetPtr, enabled ? 1 : 0, ts),
                    as: E2eeSignedToggle.self
                )
            }
        }
    }

    public func verifyDmToggle(
        target: String,
        actorAccount: String,
        actorDevice: String,
        enabled: Bool,
        ts: UInt64,
        sigB64: String
    ) throws -> Bool {
        try withHandle { h in
            target.withCString { targetPtr in
                actorAccount.withCString { actorPtr in
                    actorDevice.withCString { devPtr in
                        sigB64.withCString { sigPtr in
                            rooftop_e2ee_engine_verify_dm_toggle(
                                h,
                                targetPtr,
                                actorPtr,
                                devPtr,
                                enabled ? 1 : 0,
                                ts,
                                sigPtr
                            ) != 0
                        }
                    }
                }
            }
        }
    }

    public func status(isDM: Bool, target: String) throws -> E2eeStatus {
        try withHandle { h in
            try target.withCString { ptr in
                try Self.decodeResult(rooftop_e2ee_engine_status(h, isDM ? 1 : 0, ptr), as: E2eeStatus.self)
            }
        }
    }

    public func unlockRecovery(_ recoveryKey: String) throws -> [[String: AnyCodable]] {
        try withHandle { h in
            try recoveryKey.withCString { ptr in
                try Self.decodeResult(rooftop_e2ee_engine_unlock_recovery(h, ptr), as: [[String: AnyCodable]].self)
            }
        }
    }

    public func resetVault() throws -> E2eeResetVaultResult {
        try withHandle { h in
            try Self.decodeResult(rooftop_e2ee_engine_reset_vault(h), as: E2eeResetVaultResult.self)
        }
    }

    public func wipeOnLogout() {
        lock.lock()
        let h = handle
        lock.unlock()
        guard let h else { return }
        if let ptr = rooftop_e2ee_engine_wipe_on_logout(h) {
            rooftop_crypto_string_free(ptr)
        }
    }

    public static func encryptAttachment(data: Data) throws -> (ciphertext: Data, meta: E2eeEncryptedAttachment) {
        let plainB64 = data.base64EncodedString()
        let enc: E2eeEncryptedAttachment = try plainB64.withCString { ptr in
            try Self.decodeResult(rooftop_e2ee_encrypt_attachment_b64(ptr), as: E2eeEncryptedAttachment.self)
        }
        guard let ct = Data(base64Encoded: enc.ciphertextB64) else {
            throw E2eeCryptoError.ffi("Invalid encrypted attachment base64")
        }
        return (ct, enc)
    }

    public static func decryptAttachment(
        ciphertext: Data,
        keyB64: String,
        ivB64: String,
        sha256Hex: String
    ) throws -> Data {
        let ctB64 = ciphertext.base64EncodedString()
        let plainB64: String = try ctB64.withCString { ctPtr in
            try keyB64.withCString { kPtr in
                try ivB64.withCString { ivPtr in
                    try sha256Hex.withCString { shaPtr in
                        try Self.decodeResult(
                            rooftop_e2ee_decrypt_attachment_b64(ctPtr, kPtr, ivPtr, shaPtr),
                            as: String.self
                        )
                    }
                }
            }
        }
        guard let plain = Data(base64Encoded: plainB64) else {
            throw E2eeCryptoError.ffi("Invalid decrypted attachment base64")
        }
        return plain
    }

    private func withHandle<T>(_ body: (OpaquePointer) throws -> T) throws -> T {
        lock.lock()
        defer { lock.unlock() }
        guard let h = handle else {
            throw E2eeCryptoError.ffi("E2eeEngine already freed")
        }
        return try body(h)
    }

    private struct FfiEnvelope<T: Decodable>: Decodable {
        let ok: T?
        let err: String?
    }

    private static func decodeResult<T: Decodable>(_ ptr: UnsafeMutablePointer<CChar>?, as type: T.Type) throws -> T {
        guard let ptr else {
            throw E2eeCryptoError.ffi("Null FFI response")
        }
        defer { rooftop_crypto_string_free(ptr) }
        let str = String(cString: ptr)
        guard let data = str.data(using: .utf8) else {
            throw E2eeCryptoError.ffi("Invalid UTF-8 FFI response")
        }
        let env = try JSONDecoder().decode(FfiEnvelope<T>.self, from: data)
        if let ok = env.ok {
            return ok
        }
        throw E2eeCryptoError.ffi(env.err ?? "Unknown E2EE error")
    }

    private static func decodeOptionalResult<T: Decodable>(_ ptr: UnsafeMutablePointer<CChar>?, as type: T.Type) throws -> T? {
        guard let ptr else {
            throw E2eeCryptoError.ffi("Null FFI response")
        }
        defer { rooftop_crypto_string_free(ptr) }
        let str = String(cString: ptr)
        guard let data = str.data(using: .utf8) else {
            throw E2eeCryptoError.ffi("Invalid UTF-8 FFI response")
        }
        let env = try JSONDecoder().decode(FfiEnvelope<T>.self, from: data)
        if let err = env.err {
            throw E2eeCryptoError.ffi(err)
        }
        return env.ok
    }

    private static func takeErrorString(_ ptr: UnsafeMutablePointer<CChar>?) -> String? {
        guard let ptr else { return nil }
        defer { rooftop_crypto_string_free(ptr) }
        let str = String(cString: ptr)
        if let data = str.data(using: .utf8),
           let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
           let err = obj["err"] as? String {
            return err
        }
        return str
    }
}
