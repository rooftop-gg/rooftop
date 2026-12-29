/// One opening of the microphone at a time. An asking that comes during it is not lost: it is answered once the turn is over,
/// be it for the same call or for the one that took its place.
struct MicrophoneTurn {
    private var taken = false
    private var askedAgain = false

    /// Takes the turn. False while another has it: that one then asks again for us.
    mutating func begins() -> Bool {
        guard !taken else {
            askedAgain = true
            return false
        }
        taken = true
        return true
    }

    /// Gives the turn back, however it went. True when someone asked meanwhile, and only then: a failure alone never tries again.
    mutating func ended() -> Bool {
        defer { askedAgain = false }
        taken = false
        return askedAgain
    }
}
