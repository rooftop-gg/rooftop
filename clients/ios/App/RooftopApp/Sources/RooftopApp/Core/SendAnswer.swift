import Foundation

/// What the server says of a message we sent, known by the nonce it left with: taken, or refused.
public struct SendAnswer: Equatable, Sendable {
    public let nonce: String
    public let taken: Bool
    /// Refused for now only, for having sent too fast.
    public let later: Bool
    /// Server refusal code when `taken == false` (e.g. `"readonly"`, `"paused"`, `"forbidden"`, `"slow_down"`, `"friends"`, `"e2ee_required"`).
    public let code: String?

    public init(nonce: String, taken: Bool, later: Bool = false, code: String? = nil) {
        self.nonce = nonce
        self.taken = taken
        self.later = later
        self.code = code
    }

    init?(frame: [String: Any]) {
        let tag = frame["t"] as? String
        let found: Any?
        switch tag {
        case "message":
            found = (frame["message"] as? [String: Any])?["nonce"]
        case "note":
            found = (frame["note"] as? [String: Any])?["nonce"]
        case "taken", "error":
            found = frame["nonce"]
        default:
            return nil
        }
        guard let nonce = found as? String, !nonce.isEmpty else { return nil }
        self.nonce = nonce
        let wasTaken = tag != "error"
        self.taken = wasTaken
        let rawCode = wasTaken ? nil : (frame["code"] as? String)
        self.code = rawCode
        self.later = !wasTaken && ["slow", "slow_down"].contains(rawCode ?? "")
    }
}
