import SwiftUI
import XCTest
@testable import RooftopApp

@MainActor
final class ScreenAudioVolumeTests: XCTestCase {
    private var suiteName = ""

    override func setUp() {
        super.setUp()
        suiteName = "rooftop.screen-audio.\(UUID().uuidString)"
    }

    override func tearDown() {
        UserDefaults(suiteName: suiteName)?.removePersistentDomain(forName: suiteName)
        super.tearDown()
    }

    private func store() -> SessionStore {
        SessionStore(defaults: UserDefaults(suiteName: suiteName)!, useKeychain: false)
    }

    func testScreenVolumeIsIndependentFromVoiceVolumeAndPersists() async throws {
        let voice = VoiceEngine(store: store())
        // Adjust voice and screen audio independently for the same broadcaster.
        voice.hear("peer-1", Hearing(volume: 1.4, muted: false, screenVolume: 0.35, screenMuted: false))
        XCTAssertEqual(voice.gain(for: "peer-1"), 1.4, accuracy: 0.001)
        XCTAssertEqual(voice.screenGain(for: "peer-1"), 0.35, accuracy: 0.001)

        // Updating voice via withVoice must preserve screenVolume and screenMuted.
        voice.hear("peer-1", voice.hears("peer-1").withVoice(volume: 0.8, muted: true))
        XCTAssertEqual(voice.gain(for: "peer-1"), 0, accuracy: 0.001)
        XCTAssertEqual(voice.screenGain(for: "peer-1"), 0.35, accuracy: 0.001)

        // Muting screen audio must leave voice intact.
        voice.hear("peer-1", voice.hears("peer-1").withVoice(muted: false))
        voice.toggleScreenMute("peer-1")
        XCTAssertEqual(voice.gain(for: "peer-1"), 0.8, accuracy: 0.001)
        XCTAssertEqual(voice.screenGain(for: "peer-1"), 0, accuracy: 0.001)

        // Unmuting restores the saved 0.35 screen volume.
        voice.toggleScreenMute("peer-1")
        XCTAssertEqual(voice.screenGain(for: "peer-1"), 0.35, accuracy: 0.001)

        // Clamps to 0...2.
        voice.setScreenVolume("peer-1", volume: 5.0)
        XCTAssertEqual(voice.screenGain(for: "peer-1"), 2.0, accuracy: 0.001)
        voice.setScreenVolume("peer-1", volume: -1.0)
        XCTAssertEqual(voice.screenGain(for: "peer-1"), 0.0, accuracy: 0.001)
        // Unmuting from 0% restores to 100%.
        voice.toggleScreenMute("peer-1")
        XCTAssertEqual(voice.screenGain(for: "peer-1"), 1.0, accuracy: 0.001)

        // Persists across restart and clears on sign-out.
        voice.setScreenVolume("peer-1", volume: 0.6)
        await voice.leave()
        let restarted = VoiceEngine(store: store())
        XCTAssertEqual(restarted.gain(for: "peer-1"), 0.8, accuracy: 0.001)
        XCTAssertEqual(restarted.screenGain(for: "peer-1"), 0.6, accuracy: 0.001)
        restarted.forgetHearing()
        XCTAssertEqual(VoiceEngine(store: store()).screenGain(for: "peer-1"), 1.0, accuracy: 0.001)
    }

    func testLegacyHearingJsonDecodesWithDefaultScreenAudio() throws {
        let legacy = Data(#"{"volume":1.25,"muted":true}"#.utf8)
        let decoded = try JSONDecoder().decode(Hearing.self, from: legacy)
        XCTAssertEqual(decoded.volume, 1.25, accuracy: 0.001)
        XCTAssertTrue(decoded.muted)
        XCTAssertEqual(decoded.screenVolume, 1.0, accuracy: 0.001)
        XCTAssertFalse(decoded.screenMuted)
    }

    func testBlockedAndDeafenedSilenceScreenAudioWhilePreservingPreference() {
        let h = Hearing(volume: 1.3, muted: false, screenVolume: 0.75, screenMuted: false)
        XCTAssertEqual(Hearing.screenGain(h, silenced: true, deafened: false), 0)
        XCTAssertEqual(Hearing.screenGain(h, silenced: false, deafened: true), 0)
        XCTAssertEqual(Hearing.screenGain(h, silenced: false, deafened: false), 0.75, accuracy: 0.001)
    }

    func testStreamAudioVolumeBarRendersCleanlyAcrossWidths() throws {
        let palette = RooftopPalette.palette(for: .obsidian)
        for width in [CGFloat(320), CGFloat(393)] {
            let view = VStack(spacing: 12) {
                StreamAudioVolumeBar(
                    volume: 0.65,
                    muted: false,
                    volumeLabel: "Volume du stream",
                    muteLabel: "Couper le son de cet écran",
                    unmuteLabel: "Remettre le son de cet écran",
                    resetLabel: "Revenir à 100 %",
                    overlayStyle: false,
                    onToggleMute: {},
                    onVolumeChange: { _ in }
                )
                StreamAudioVolumeBar(
                    volume: 1.0,
                    muted: true,
                    volumeLabel: "Volume du stream",
                    muteLabel: "Couper le son de cet écran",
                    unmuteLabel: "Remettre le son de cet écran",
                    resetLabel: "Revenir à 100 %",
                    overlayStyle: true,
                    onToggleMute: {},
                    onVolumeChange: { _ in }
                )
            }
            .padding(16)
            .frame(width: width)
            .background(palette.bg)
            .environment(\.rooftopPalette, palette)

            let renderer = ImageRenderer(content: view)
            renderer.scale = 2
            let image = try XCTUnwrap(renderer.uiImage)
            let png = try XCTUnwrap(image.pngData())
            XCTAssertGreaterThan(png.count, 3000)
            if let dir = ProcessInfo.processInfo.environment["ROOFTOP_SNAPSHOT_DIR"], !dir.isEmpty {
                try png.write(to: URL(fileURLWithPath: dir).appendingPathComponent("stream-vol-\(Int(width)).png"))
            }
        }
    }
}
