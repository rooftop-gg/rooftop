import SwiftUI

/// How long our call has lasted, since its start and not since we came in. It alone is drawn again each second, and
/// the system stops it off screen.
struct VoiceTimerText: View {
    @EnvironmentObject private var app: AppModel
    let session: ActiveVoiceSession

    var body: some View {
        let start = app.voiceStarts.start(isHome: session.isHome, serverURL: session.serverURL, targetID: session.targetID) ?? session.startedAt
        // Never from a start to come (this phone's clock is behind): nothing would tick before it.
        TimelineView(.periodic(from: min(start, session.startedAt), by: 1)) { tick in
            let text = VoiceTimer.text(since: start, now: tick.date)
            Text(text)
                .monospacedDigit()
                .lineLimit(1)
                .accessibilityLabel("\(app.l10n.t("Durée de la session vocale", "Voice session duration")) \(text)")
        }
    }
}
