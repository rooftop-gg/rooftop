import AVFoundation

/// A microphone the system offers for the call.
struct CallMic: Identifiable, Equatable {
    let id: String
    let name: String
    let builtIn: Bool
    let used: Bool

    @MainActor
    static func now() -> [CallMic] {
        let session = AVAudioSession.sharedInstance()
        let used = session.currentRoute.inputs.first?.uid
        return (session.availableInputs ?? []).map {
            CallMic(id: $0.uid, name: $0.portName, builtIn: $0.portType == .builtInMic, used: $0.uid == used)
        }
    }
}

extension CallKitManager {
    /// Only where the sound is taken changes: a muted microphone stays so, its track is not touched.
    func choose(_ mic: CallMic) {
        let session = AVAudioSession.sharedInstance()
        guard let port = session.availableInputs?.first(where: { $0.uid == mic.id }) else { return }
        if !mic.builtIn {
            // While the sound is forced to the loudspeaker, the system only takes the microphone of the phone.
            if wantSpeaker, !Self.isPadDevice { setSpeaker(false) }
            try? session.overrideOutputAudioPort(.none)
        }
        do {
            try session.setPreferredInput(port)
        } catch {
            onReportError?("ios_audio_session", RooftopErrorScrubber.describeError(error, context: "choose_mic"))
        }
        refreshRoute()
    }
}
