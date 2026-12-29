import AVFoundation
import LiveKit
import SwiftUI

/// The settings of a call, where it is shown: as the menus of the bar on the web (`src/app/voice/dock-menus.ts`).
struct VoiceSettingsSheet: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                Section(app.l10n.t("Ce que tu entends", "What you hear")) {
                    VoicesVolume()
                    SoundOutput()
                }
                .listRowBackground(palette.surface)
                Section(app.l10n.t("Micro", "Mic")) {
                    MicChoices()
                }
                .listRowBackground(palette.surface)
                Section(app.l10n.t("Pour parler", "To talk")) {
                    Picker(app.l10n.t("Pour parler", "To talk"), selection: Binding(
                        get: { app.voice.choices.holdToTalk },
                        set: { next in app.voice.choose { $0.holdToTalk = next } }
                    )) {
                        Text(app.l10n.t("Voix libre", "Open mic")).tag(false)
                        Text(app.l10n.t("Maintenir", "Hold")).tag(true)
                    }
                    .pickerStyle(.segmented)
                }
                .listRowBackground(palette.surface)
                Section(app.l10n.camera) {
                    CameraSettings()
                }
                .listRowBackground(palette.surface)
            }
            .scrollContentBackground(.hidden)
            .background(palette.bg.ignoresSafeArea())
            .navigationTitle(app.l10n.t("Réglages", "Settings"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button(app.l10n.done) { dismiss() } } }
        }
        .presentationDetents([.medium, .large])
    }
}

/// Over the volume of each person, which stays as it was set.
private struct VoicesVolume: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette

    var body: some View {
        let title = app.l10n.t("Volume des voix", "Voice volume")
        let volume = app.voice.choices.volume
        let shown = "\(Int((volume * 100).rounded())) %"
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text(title).foregroundColor(palette.textPrimary)
                Spacer()
                Text(shown).font(.ui(.subheadline, .bold).monospacedDigit()).foregroundColor(palette.textPrimary)
            }
            .accessibilityHidden(true)
            HStack(spacing: 12) {
                Image(systemName: volume == 0 ? "speaker.slash" : "speaker.wave.2")
                    .font(.icon(.body))
                    .foregroundColor(palette.textPrimary)
                    .frame(width: 26)
                    .accessibilityHidden(true)
                Slider(value: Binding(
                    get: { volume },
                    set: { next in app.voice.choose { $0.volume = (next * 100).rounded() / 100 } }
                ), in: 0...1)
                .tint(palette.accent)
                .accessibilityLabel(title)
                .accessibilityValue(shown)
            }
        }
    }
}

/// Where the sound goes: the system's own choice, which CallKit and Bluetooth follow.
private struct SoundOutput: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette

    var body: some View {
        HStack {
            Label(app.l10n.t("Sortie", "Output"), systemImage: app.callKit.currentRoute.systemImage).foregroundColor(palette.textPrimary)
            Spacer()
            NativeAudioRoutePicker(tintColor: UIColor(palette.textPrimary))
                .frame(width: 44, height: 44)
                .accessibilityLabel(app.l10n.t("Sortie", "Output"))
        }
    }
}

/// The microphones the system has for this call. The list follows what is plugged in or connected meanwhile.
private struct MicChoices: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette
    @State private var mics: [CallMic] = []

    var body: some View {
        ForEach(mics) { mic in
            Button {
                app.callKit.choose(mic)
                mics = CallMic.now()
            } label: {
                HStack {
                    Text(mic.name).foregroundColor(palette.textPrimary)
                    Spacer()
                    if mic.used { Image(systemName: "checkmark").foregroundColor(palette.accent).accessibilityHidden(true) }
                }
            }
            .accessibilityAddTraits(mic.used ? .isSelected : [])
        }
        .onAppear { mics = CallMic.now() }
        .onReceive(NotificationCenter.default.publisher(for: AVAudioSession.routeChangeNotification).receive(on: DispatchQueue.main)) { _ in
            mics = CallMic.now()
        }
    }
}

/// Our picture before the others see it, and how the camera goes out.
private struct CameraSettings: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette
    @Environment(\.scenePhase) private var phase
    @State private var asked = false

    var body: some View {
        let on = app.voice.session?.cameraEnabled == true
        Group {
            if let track = app.voice.preview {
                SwiftUIVideoView(track, layoutMode: .fill, mirrorMode: app.voice.choices.mirror ? .auto : .off)
                    .frame(height: 220)
                    .background(Color.black)
                    .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                    .accessibilityLabel(app.l10n.t("Aperçu caméra", "Camera preview"))
            }
            if !on {
                Button { show(!asked) } label: {
                    Label(
                        asked ? app.l10n.t("Arrêter l'aperçu", "Stop preview") : app.l10n.t("Aperçu caméra", "Camera preview"),
                        systemImage: asked ? "eye.slash" : "eye"
                    )
                }
            }
            Button {
                asked = false
                Task { await app.voice.toggleCamera() }
            } label: {
                Label(
                    on ? app.l10n.t("Couper la caméra", "Turn off camera") : app.l10n.t("Allumer la caméra", "Turn on camera"),
                    systemImage: on ? "video.slash" : "video"
                )
            }
            Toggle(app.l10n.t("Effet miroir", "Mirror preview"), isOn: Binding(
                get: { app.voice.choices.mirror },
                set: { next in app.voice.choose { $0.mirror = next } }
            ))
            Toggle(app.l10n.t("Flou d'arrière-plan", "Background blur"), isOn: Binding(
                get: { app.voice.choices.blur },
                set: { next in app.voice.choose { $0.blur = next } }
            ))
            CameraQualityPicker()
        }
        .foregroundColor(palette.textPrimary)
        .onChange(of: app.voice.cameraQuality) { _ in if asked { show(true) } }
        .onChange(of: app.voice.choices.blur) { _ in if asked { show(true) } }
        .onChange(of: phase) { if $0 == .background { show(false) } }
        .onDisappear { show(false) }
    }

    private func show(_ on: Bool) {
        asked = on
        Task {
            guard on else {
                await app.voice.showPreview(false)
                return
            }
            guard await AVCaptureDevice.requestAccess(for: .video) else {
                asked = false
                app.showToast(app.l10n.t("Autorise l'accès à l'appareil photo dans Réglages", "Allow camera access in Settings"))
                return
            }
            // Closed while the system was asking.
            guard asked else { return }
            if await !app.voice.showPreview(true) { asked = false }
        }
    }
}
