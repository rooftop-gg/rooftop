import Foundation

/// What one set for every call on this device, as the voice settings of the web (`src/runtime/voice/settings.ts`).
struct VoiceChoices: Codable, Equatable, Sendable {
    /// How loud everybody is heard, from 0 to 1, over the volume of each person.
    var volume = 1.0
    /// Our own picture as in a mirror, for us alone: the others see it as it is.
    var mirror = true
    /// What is behind us is blurred before the picture goes out.
    var blur = false
    /// Heard only while a button is held, instead of all the time.
    var holdToTalk = false

    /// What a sound of the call, already set for its person, is multiplied by here.
    func loudness(_ gain: Double) -> Double { gain * min(max(volume, 0), 1) }

    /// Whether one is heard: a cut microphone stays so, whatever is held.
    func opensMicrophone(cut: Bool, held: Bool) -> Bool { !cut && (held || !holdToTalk) }

    /// How far out of the button a finger still holds it: a thumb rolls, it does not leave.
    static let holdMargin = 40.0

    /// Whether a finger pressed on a button of `width` by `height` still holds it from `x` and `y`.
    static func stillHolds(x: Double, y: Double, width: Double, height: Double) -> Bool {
        x >= -holdMargin && x <= width + holdMargin && y >= -holdMargin && y <= height + holdMargin
    }

    /// How long the microphone stays open once the button is let go: the end of a word is not lost (`pttReleaseMs`).
    static let releaseNanoseconds: UInt64 = 200_000_000
}

extension VoiceChoices {
    /// A choice that an older version did not know is as it comes.
    init(from decoder: Decoder) throws {
        let kept = try decoder.container(keyedBy: CodingKeys.self)
        self.init()
        volume = try kept.decodeIfPresent(Double.self, forKey: .volume) ?? volume
        mirror = try kept.decodeIfPresent(Bool.self, forKey: .mirror) ?? mirror
        blur = try kept.decodeIfPresent(Bool.self, forKey: .blur) ?? blur
        holdToTalk = try kept.decodeIfPresent(Bool.self, forKey: .holdToTalk) ?? holdToTalk
    }
}
