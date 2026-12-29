import Foundation
import LiveKit
import RooftopCryptoFFI

public enum VoiceCryptoError: LocalizedError, Sendable {
    case ffi(String)

    public var errorDescription: String? {
        switch self {
        case .ffi(let msg): return msg
        }
    }
}

/// What the app has to do, as `rooftop-crypto/src/voice_call.rs` says it (`CallStep`, `CallAct`).
struct VoiceCallStep: Decodable {
    let acts: [VoiceCallAct]
    let next: UInt64?
}

struct VoiceCallAct: Decodable {
    let act: String
    let op: [String: AnyCodable]?
    let seq: UInt64?
    let snapshot: VoiceEpochKeys?
    let departed: [String]?
    let shred_b64: String?
    let on: Bool?
    let status: VoiceCallStatus?
    let reason: String?
    let detail: String?
}

struct VoiceEpochKeys: Decodable, Equatable {
    struct Sender: Decodable, Equatable {
        let identity: String
        let key_b64: String
    }

    let epoch: UInt64
    let key_index: Int32
    let sender_keys: [Sender]
}

struct VoiceCallStatus: Decodable {
    struct State: Decodable {
        let status: String
        let epoch: UInt64
        let privacyCode: String
        let unverifiedPeers: [String]
    }

    let state: State
    let locked: Bool
    let clear: Bool
    let seen: Bool
}

/// One call's encryption in `rooftop-crypto`: the logic every Rooftop app runs. Not thread-safe: its owner calls it from one place.
final class VoiceCallBridge {
    private let handle: OpaquePointer

    init(identity: String, scope: String, required: Bool) throws {
        var error: UnsafeMutablePointer<CChar>?
        guard let opened = rooftop_voice_call_new(identity, scope, required ? 1 : 0, &error) else {
            throw VoiceCryptoError.ffi(Self.text(error) ?? "Failed to open the call's encryption")
        }
        handle = opened
    }

    deinit { rooftop_voice_call_free(handle) }

    func feed(_ event: [String: Any], at nowMs: UInt64) throws -> VoiceCallStep {
        struct Answer: Decodable {
            let ok: VoiceCallStep?
            let err: String?
        }
        let told = String(decoding: try JSONSerialization.data(withJSONObject: event), as: UTF8.self)
        guard let said = Self.text(rooftop_voice_call_feed(handle, nowMs, told)) else { throw VoiceCryptoError.ffi("No answer") }
        let answer = try JSONDecoder().decode(Answer.self, from: Data(said.utf8))
        guard let step = answer.ok else { throw VoiceCryptoError.ffi(answer.err ?? "Unknown crypto error") }
        return step
    }

    private static func text(_ ptr: UnsafeMutablePointer<CChar>?) -> String? {
        guard let ptr else { return nil }
        defer { rooftop_crypto_string_free(ptr) }
        return String(cString: ptr)
    }
}

/// The encryption of one call, on iPhone. What to answer the server is decided in Rust (`voice_call.rs`); here is what
/// only this app can do: put the keys in LiveKit, send, wait.
@MainActor
final class VoiceCallCrypto {
    struct Host {
        /// False when it could not leave: the connection to the server is down.
        let send: ([String: Any]) -> Bool
        let encrypt: (Bool) -> Void
        let changed: (VoiceCallStatus) -> Void
        let report: (String) -> Void
    }

    /// The rest repairs itself and is only of use beside one of these.
    private static let reported: Set<String> = [
        "mls_welcome_timeout", "mls_op_error_exhausted", "mls_rejected_exhausted", "mls_rekey_failed", "mls_scope_mismatch", "mls_commit_refused",
        "mls_unreadable", "mls_back_unanswered",
    ]

    private let bridge: VoiceCallBridge
    private let keys: BaseKeyProvider
    private let host: Host
    private var waiting: [[String: Any]] = []
    private var obeying = false
    private var closed = false
    private var wake: Task<Void, Never>?
    private(set) var status: VoiceCallStatus?

    init(identity: String, scope: String, required: Bool, keys: BaseKeyProvider, host: Host) throws {
        bridge = try VoiceCallBridge(identity: identity, scope: scope, required: required)
        self.keys = keys
        self.host = host
    }

    func start() { feed("start") }

    func server(_ op: [String: AnyCodable]) { feed("server", ["op": op.mapValues(\.value)]) }

    /// The connection to the server is back while the call went on, and our seat was asked for again.
    func signallingBack() { feed("back") }

    /// The server gave a new pass for the call that goes on.
    func goOn() { feed("again") }

    func peers(_ ids: Set<String>) { feed("peers", ["ids": ids.sorted()]) }

    /// The server said nothing of encryption in the time given to it: an old one.
    func noAnswer() { feed("no_answer") }

    /// Whether all that arrives of someone can be read, each time it changes (`UnreadTracks`).
    func heard(_ id: String, ok: Bool) { feed("heard", ["id": id, "ok": ok]) }

    func close() {
        closed = true
        waiting.removeAll()
        wake?.cancel()
    }

    private func feed(_ on: String, _ more: [String: Any] = [:]) {
        guard !closed else { return }
        waiting.append(more.merging(["on": on]) { $1 })
        guard !obeying else { return }
        obeying = true
        defer { obeying = false }
        while !closed, !waiting.isEmpty {
            do {
                let step = try bridge.feed(waiting.removeFirst(), at: clock_gettime_nsec_np(CLOCK_MONOTONIC) / 1_000_000)
                for act in step.acts where !closed { obey(act) }
                comeBack(in: step.next)
            } catch {
                host.report(RooftopErrorScrubber.describeError(error, context: "voice_call_feed on=\(on)"))
            }
        }
    }

    private func comeBack(in ms: UInt64?) {
        wake?.cancel()
        guard let ms, !closed else { return }
        wake = Task { [weak self] in
            try? await Task.sleep(nanoseconds: ms * 1_000_000)
            guard !Task.isCancelled else { return }
            self?.feed("tick")
        }
    }

    private func obey(_ act: VoiceCallAct) {
        switch act.act {
        case "send":
            if let op = act.op, !host.send(op.mapValues(\.value)) { feed("send_failed") }
        case "keys":
            feed("installed", ["seq": act.seq ?? 0, "ok": install(act)])
        case "encrypt":
            host.encrypt(act.on ?? true)
        case "status":
            guard let now = act.status else { return }
            status = now
            host.changed(now)
        case "note":
            if let reason = act.reason, Self.reported.contains(reason) { host.report("\(reason) \(act.detail ?? "")") }
        default:
            break
        }
    }

    private func install(_ act: VoiceCallAct) -> Bool {
        guard let epoch = act.snapshot else { return false }
        let fresh = epoch.sender_keys.compactMap { sender in Data(base64Encoded: sender.key_b64).map { (sender.identity, $0) } }
        guard fresh.count == epoch.sender_keys.count else { return false }
        if let shred = act.shred_b64.flatMap({ Data(base64Encoded: $0) }) {
            for id in act.departed ?? [] {
                for slot in 0..<Int32(RooftopConfig.sframeKeyRingSize) { keys.setKey(keyData: shred, participantId: id, index: slot) }
            }
        }
        for (id, key) in fresh { keys.setKey(keyData: key, participantId: id, index: epoch.key_index) }
        keys.setCurrentKeyIndex(epoch.key_index)
        host.encrypt(true)
        return true
    }
}
