import PhotosUI
import SwiftUI
import UIKit
import UniformTypeIdentifiers

/// Opening the menu alone must never take a screenshot.
struct FeedbackMenu: View {
    @EnvironmentObject private var app: AppModel

    var body: some View {
        Menu {
            FeedbackMenuItem()
        } label: {
            Image(systemName: "ellipsis")
                .frame(minWidth: 44, minHeight: 44)
                .contentShape(Rectangle())
        }
        .accessibilityLabel(app.l10n.sendFeedback)
    }
}

struct FeedbackMenuItem: View {
    @EnvironmentObject private var app: AppModel

    var body: some View {
        Button {
            app.openFeedbackWithSnapshot()
        } label: {
            Label(app.l10n.sendFeedback, systemImage: "exclamationmark.bubble")
        }
    }
}

/// A capture that goes with the feedback, and what was drawn on it.
private struct FeedbackShot: Identifiable, Equatable {
    let id = UUID()
    let jpeg: Data
    let image: UIImage
    let auto: Bool
    var marks = ShotMarks()

    init?(_ jpeg: Data, auto: Bool = false) {
        guard let image = UIImage(data: jpeg) else { return nil }
        (self.jpeg, self.image, self.auto) = (jpeg, image, auto)
    }

    /// What leaves. Nil when its marks could not be put in it.
    var sent: Data? { marks.isEmpty ? jpeg : marks.burned(into: image) }
}

/// Auto-captured screenshots alone never enable Send: the user must type, draw, or attach media.
enum FeedbackSubmission {
    @MainActor static func countdown(tick: (Int) -> Void) async throws {
        for seconds in (1...5).reversed() {
            try Task.checkCancellation()
            tick(seconds)
            try await Task.sleep(nanoseconds: 1_000_000_000)
        }
    }

    static func hasText(_ draft: String) -> Bool {
        let trimmed = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.count >= 3 { return true }
        guard trimmed.count >= 2 else { return false }
        return trimmed.unicodeScalars.contains { scalar in
            switch scalar.value {
            case 0x3040...0x309F, // Hiragana
                 0x30A0...0x30FF, // Katakana
                 0x3400...0x4DBF, // CJK Extension A
                 0x4E00...0x9FFF, // CJK Unified Ideographs
                 0xAC00...0xD7AF: // Hangul Syllables
                return true
            default:
                return false
            }
        }
    }

    static func canSend(
        text: String,
        sending: Bool,
        transcribing: Bool,
        hasManualShot: Bool,
        hasMarkedShot: Bool,
        hasVideo: Bool
    ) -> Bool {
        !sending && !transcribing && (hasText(text) || hasManualShot || hasMarkedShot || hasVideo)
    }
}

/// What one thinks of Rooftop, in one window: words written, pasted or said, captures one circles or hides things on right
/// there, a video, and the technical details, which one may read first. What is written is kept when it closes.
public struct FeedbackSheet: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette
    @Environment(\.dismiss) private var dismiss

    @State private var text = ""
    @State private var isComposerFocused = false
    @State private var shots: [FeedbackShot] = []
    /// The capture drawn on.
    @State private var shown: UUID?
    @State private var tool = ShotMarks.Tool.circle
    @State private var pickedImages: [PhotosPickerItem] = []
    @State private var pickedVideo: PhotosPickerItem?
    @State private var videoDataURL: String?
    @State private var videoSummary: String?
    @State private var includeDiagnostics = true
    @State private var showDiagnosticsPreview = false
    @State private var sending = false
    @State private var secondsLeft = 0
    @State private var pending: Task<Void, Never>?
    @State private var error: String?
    @State private var opened = false
    @StateObject private var dictation = FeedbackDictationController()

    private let maxShots = 6
    private let maxVideoBytes = 12 * 1024 * 1024

    public init() {}

    private var hasManualShot: Bool {
        shots.contains { !$0.auto }
    }

    private var hasMarkedShot: Bool {
        shots.contains { !$0.marks.isEmpty }
    }

    private var canSend: Bool {
        FeedbackSubmission.canSend(
            text: text,
            sending: sending,
            transcribing: dictation.status == .transcribing,
            hasManualShot: hasManualShot,
            hasMarkedShot: hasMarkedShot,
            hasVideo: videoDataURL != nil
        )
    }

    private func toggleDictation() {
        if dictation.isActive {
            dictation.stop()
            return
        }
        guard dictation.status != .transcribing else { return }
        isComposerFocused = false
        Task { await dictation.start() }
    }

    private func add(_ images: [UIImage]) {
        let added = images.prefix(max(0, maxShots - shots.count)).compactMap { $0.jpegData(compressionQuality: 0.8).flatMap { FeedbackShot($0) } }
        guard let last = added.last else { return }
        shots.append(contentsOf: added)
        shown = last.id
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
    }

    private func handlePasteProviders(_ providers: [NSItemProvider]) {
        for provider in providers {
            if provider.canLoadObject(ofClass: UIImage.self) {
                provider.loadObject(ofClass: UIImage.self) { obj, _ in
                    if let img = obj as? UIImage {
                        DispatchQueue.main.async {
                            add([img])
                        }
                    }
                }
            } else if provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) {
                provider.loadItem(forTypeIdentifier: UTType.plainText.identifier, options: nil) { item, _ in
                    let pasted: String?
                    if let str = item as? String {
                        pasted = str
                    } else if let data = item as? Data {
                        pasted = String(data: data, encoding: .utf8)
                    } else {
                        pasted = nil
                    }
                    if let clean = pasted?.trimmingCharacters(in: .whitespacesAndNewlines), !clean.isEmpty {
                        DispatchQueue.main.async {
                            text = text.isEmpty ? clean : "\(text)\n\(clean)"
                        }
                    }
                }
            }
        }
    }

    @ViewBuilder
    private var dictationBannerView: some View {
        if dictation.roomPaused || dictation.status == .denied || dictation.status == .error {
            let isErr = dictation.status == .denied || dictation.status == .error
            let bannerText: String = {
                if dictation.status == .denied { return app.l10n.dictateMicDenied }
                if dictation.status == .error { return app.l10n.dictateUnavailable }
                return app.l10n.dictateRoomPaused
            }()
            HStack(spacing: 8) {
                Image(systemName: isErr ? "mic.slash.fill" : "waveform")
                    .font(.icon(.caption))
                    .foregroundColor(isErr ? palette.dangerText : palette.accent)
                Text(bannerText)
                    .font(.ui(.caption, .medium))
                    .foregroundColor(isErr ? palette.dangerText : palette.textPrimary)
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .background(
                isErr ? palette.danger.opacity(0.14) : palette.accent.opacity(0.14),
                in: RoundedRectangle(cornerRadius: 10, style: .continuous)
            )
            .overlay(
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .stroke(isErr ? palette.danger.opacity(0.4) : palette.accent.opacity(0.35), lineWidth: 1)
            )
        }
    }

    @ViewBuilder
    private var dictationActionButton: some View {
        let dictBusy = dictation.status == .transcribing
        let dictActive = dictation.isActive
        let fgColor: Color = dictActive ? palette.dangerText : palette.textSecondary
        let borderColor: Color = dictActive ? palette.danger.opacity(0.65) : (dictBusy ? palette.accent.opacity(0.5) : palette.border)
        let labelText: String = dictActive ? app.l10n.dictateStop : (dictBusy ? app.l10n.dictateTranscribing : app.l10n.dictate)

        Button { toggleDictation() } label: {
            HStack(spacing: 6) {
                if dictBusy {
                    ProgressView().scaleEffect(0.75)
                } else {
                    Image(systemName: dictActive ? "stop.fill" : "mic").font(.icon(.caption, .semibold))
                }
                if dictActive { DictationWaveBars(level: dictation.level, color: palette.dangerText) }
                Text(labelText).font(.ui(.subheadline, .semibold)).lineLimit(1)
            }
            .modifier(FeedbackChip(color: fgColor, edge: borderColor))
        }
        .buttonStyle(.plain)
        .disabled(sending || dictBusy)
    }

    @ViewBuilder
    private var outdatedUpdateHintView: some View {
        let status = app.appUpdateStatus
        if status.showFeedbackHint {
            HStack(spacing: 10) {
                Image(systemName: "arrow.down.circle.fill")
                    .font(.icon(.headline, .semibold))
                    .foregroundColor(palette.accent)
                VStack(alignment: .leading, spacing: 2) {
                    Text("\(app.l10n.t("Mise à jour disponible", "Update available")) · Rooftop \(status.latestVersion)")
                        .font(.ui(.caption, .bold))
                        .foregroundColor(palette.textPrimary)
                    Text(app.l10n.t(
                        "Ton souci est peut-être déjà corrigé dans la dernière version.",
                        "Your issue may already be fixed in the latest version."
                    ))
                        .font(.ui(.caption))
                        .foregroundColor(palette.textSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 4)
                Button {
                    app.openAppStoreForUpdate()
                } label: {
                    Text(app.l10n.t("Mettre à jour", "Update"))
                        .font(.ui(.caption, .bold))
                        .foregroundColor(.white)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 6)
                        .background(palette.accent, in: Capsule())
                }
                .buttonStyle(.plain)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 10)
            .background(palette.accent.opacity(0.14), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(palette.accent.opacity(0.35), lineWidth: 1))
        }
    }

    public var body: some View {
        SheetPage(title: app.l10n.t("Donner un avis", "Send feedback"), held: sending) {
            VStack(alignment: .leading, spacing: 12) {
                outdatedUpdateHintView
                Text(app.l10n.t("Envoyé à l'équipe Rooftop", "Sent to the Rooftop team"))
                    .font(.ui(.caption))
                    .foregroundColor(palette.textMuted)
                words
                dictationBannerView
                if let index = shots.firstIndex(where: { $0.id == shown }) {
                    capture(index)
                    tools(index)
                }
                if shots.count > 1 { strip }
                if let videoSummary { video(videoSummary) }
                additions
                diagnostics
            }
            .disabled(sending)
        } foot: {
            VStack(alignment: .leading, spacing: 8) {
                if let error {
                    Text(error).font(.ui(.footnote)).foregroundColor(palette.dangerText).fixedSize(horizontal: false, vertical: true)
                }
                HStack(spacing: 10) {
                    CardButton(app.l10n.cancel, nil) {
                        if secondsLeft > 0 { undoSend() }
                        else if !sending { dismiss() }
                    }.disabled(sending && secondsLeft == 0)
                    CardButton(secondsLeft > 0 ? "\(app.l10n.send) (\(secondsLeft) s)" : app.l10n.send,
                               nil, .main, busy: sending && secondsLeft == 0, action: send)
                        .disabled(!canSend)
                        .opacity(canSend || sending ? 1 : 0.5)
                        .accessibilityIdentifier("feedback-send")
                }
            }
            .padding(.top, 8)
        }
        .onDisappear { undoSend(); dictation.stop() }
        .onAppear {
            guard !opened else { return }
            opened = true
            text = app.store.feedbackDraft
            #if DEBUG
            // What a finger would do here, for the photos of a simulator, which has none.
            if ProcessInfo.processInfo.environment["ROOFTOP_DEBUG_ROUTE"] == "feedback:marks", let picture = RooftopAssets.uiImage(named: "avatar-3") {
                add([picture])
                let whole = CGSize(width: 1, height: 1)
                for turn in stride(from: 0.0, through: 2 * .pi, by: 0.2) { shots[0].marks.draw(.circle, at: CGPoint(x: 0.5 + 0.2 * cos(turn), y: 0.35 + 0.2 * sin(turn)), in: whole) }
                shots[0].marks.lift()
                for x in [0.2, 0.8] { shots[0].marks.draw(.hide, at: CGPoint(x: x, y: 0.85), in: whole) }
                shots[0].marks.lift()
            }
            #endif
            dictation.open(
                draft: text,
                transcribe: { [weak app] wav, live in await app?.transcribeFeedbackAudio(wavData: wav, live: live) ?? (0, Data()) },
                isolateVoiceRoom: { [weak app] active in await app?.setFeedbackDictationIsolated(active) ?? false },
                onDraftUpdate: { next in
                    text = next
                    app.store.feedbackDraft = next
                }
            )
            if let shot = app.pendingFeedbackScreenshotData.flatMap({ FeedbackShot($0, auto: true) }) {
                shots = [shot]
                shown = shot.id
            } else if shots.isEmpty {
                // Nothing to draw on: one writes at once.
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.12) { isComposerFocused = true }
            }
        }
    }

    // MARK: - The words

    private var words: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(app.l10n.t("Ton avis", "Your feedback")).font(.ui(.caption)).foregroundColor(palette.textMuted).padding(.horizontal, 13).padding(.top, 9)
            PasteAwareTextView(
                text: $text,
                isFocused: $isComposerFocused,
                placeholder: app.l10n.feedbackPlaceholder,
                textColor: UIColor(palette.textPrimary),
                placeholderColor: UIColor(palette.textMuted),
                tintColor: UIColor(palette.accent),
                font: RooftopFont.uiFont(.regular, size: 16, style: .callout),
                minHeight: shots.isEmpty ? 96 : 36,
                maxHeight: 160,
                acceptsImages: true,
                onPasteImages: add
            )
            .padding(.horizontal, 8)
            .padding(.bottom, 2)
        }
        .background(palette.bg, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .stroke(isComposerFocused ? palette.accent : palette.border, lineWidth: isComposerFocused ? 1.5 : 1)
        )
        .onChange(of: text) { newValue in
            dictation.type(newValue)
            app.store.feedbackDraft = newValue
        }
    }

    // MARK: - The captures

    private func capture(_ index: Int) -> some View {
        let shot = shots[index]
        let ratio = shot.image.size.width / max(1, shot.image.size.height)
        return Image(uiImage: shot.image)
            .resizable()
            .aspectRatio(ratio, contentMode: .fit)
            .overlay {
                GeometryReader { box in
                    Canvas { paper, size in
                        for stroke in shot.marks.strokes {
                            paper.stroke(
                                ShotMarks.path(stroke, in: size), with: .color(Color(uiColor: ShotMarks.color(stroke.tool))),
                                style: StrokeStyle(lineWidth: ShotMarks.width(stroke.tool, in: size), lineCap: .round, lineJoin: .round)
                            )
                        }
                    }
                    .contentShape(Rectangle())
                    // Before the page, which would scroll instead.
                    .highPriorityGesture(
                        DragGesture(minimumDistance: 0)
                            .onChanged { finger in
                                isComposerFocused = false
                                shots[index].marks.draw(tool, at: finger.location, in: box.size)
                            }
                            .onEnded { _ in shots[index].marks.lift() }
                    )
                }
            }
            .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(palette.border, lineWidth: 1))
            .overlay(alignment: .topTrailing) {
                Button { remove(shot.id) } label: {
                    Image(systemName: "xmark.circle.fill")
                        .font(.icon(.title3))
                        .symbolRenderingMode(.palette)
                        .foregroundStyle(.white, .black.opacity(0.7))
                        .padding(8)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .offset(x: 20, y: -16)
                .accessibilityLabel(app.l10n.t("Retirer", "Remove"))
            }
            .frame(maxWidth: .infinity)
            .frame(height: 250)
            .padding(.top, 4)
            .accessibilityElement(children: .contain)
            .accessibilityLabel(app.l10n.t("Image", "Image"))
    }

    private func remove(_ id: UUID) {
        shots.removeAll { $0.id == id }
        if shown == id { shown = shots.last?.id }
    }

    private func tools(_ index: Int) -> some View {
        let bare = shots[index].marks.isEmpty
        return HStack(spacing: 4) {
            SheetChoice(options: [
                (.circle, app.l10n.t("Entourer", "Circle"), "pencil"),
                (.hide, app.l10n.t("Masquer", "Hide"), "eye.slash")
            ], picked: $tool)
            sign("arrow.uturn.backward", app.l10n.t("Annuler le dernier trait", "Undo the last mark"), off: bare) { shots[index].marks.undo() }
            sign("trash", app.l10n.t("Tout effacer", "Erase everything drawn"), off: bare) { shots[index].marks.clear() }
        }
    }

    private func sign(_ symbol: String, _ label: String, off: Bool, _ action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.icon(.callout, .medium))
                .foregroundColor(palette.textSecondary)
                .opacity(off ? 0.4 : 1)
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(off)
        .accessibilityLabel(label)
    }

    private var strip: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(shots) { shot in
                    Button { shown = shot.id } label: {
                        Image(uiImage: shot.image)
                            .resizable()
                            .scaledToFill()
                            .frame(width: 44, height: 60)
                            .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                            .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(shot.id == shown ? palette.accent : palette.border, lineWidth: shot.id == shown ? 2 : 1))
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(app.l10n.t("Image", "Image"))
                    .accessibilityAddTraits(shot.id == shown ? .isSelected : [])
                }
            }
            .padding(1)
        }
    }

    private func video(_ summary: String) -> some View {
        HStack(spacing: 8) {
            Image(systemName: "film").font(.icon(.caption)).foregroundColor(palette.accent)
            Text(summary).font(.ui(.footnote, .medium)).foregroundColor(palette.textPrimary).lineLimit(1)
            Spacer()
            Button {
                videoDataURL = nil
                videoSummary = nil
            } label: {
                Image(systemName: "xmark.circle.fill").foregroundColor(palette.textMuted)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(app.l10n.t("Retirer", "Remove"))
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(palette.surfaceElevated, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
    }

    // MARK: - What one adds

    private var additions: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                if shots.count < maxShots {
                    PhotosPicker(selection: $pickedImages, maxSelectionCount: max(1, maxShots - shots.count), matching: .images) {
                        chip(app.l10n.t("Image", "Image"), "photo")
                    }
                    .onChange(of: pickedImages) { items in
                        guard !items.isEmpty else { return }
                        Task {
                            var images: [UIImage] = []
                            for item in items {
                                if let data = try? await item.loadTransferable(type: Data.self), let image = UIImage(data: data) { images.append(image) }
                            }
                            add(images)
                            pickedImages = []
                        }
                    }
                }
                PhotosPicker(selection: $pickedVideo, matching: .videos) { chip(app.l10n.t("Vidéo", "Video"), "film") }
                    .onChange(of: pickedVideo) { item in
                        guard let item else { return }
                        Task {
                            if let data = try? await item.loadTransferable(type: Data.self) { attach(video: data) }
                            pickedVideo = nil
                        }
                    }
                dictationActionButton
                PasteButton(supportedContentTypes: [.image, .png, .jpeg, .utf8PlainText]) { handlePasteProviders($0) }
                    .buttonBorderShape(.capsule)
                    .labelStyle(.iconOnly)
                    .tint(palette.surfaceHighlight)
            }
            .padding(.horizontal, 1)
        }
    }

    private func chip(_ label: String, _ symbol: String) -> some View {
        HStack(spacing: 6) {
            Image(systemName: symbol).font(.icon(.caption, .semibold))
            Text(label).font(.ui(.subheadline, .semibold)).lineLimit(1)
        }
        .modifier(FeedbackChip(color: palette.textSecondary, edge: palette.border))
    }

    private func attach(video data: Data) {
        guard data.count <= maxVideoBytes else {
            error = app.l10n.t("Vidéo trop lourde (12 Mo max).", "Video too large (12 MB max).")
            return
        }
        let mb = String(format: "%.1f", Double(data.count) / (1024 * 1024))
        videoDataURL = "data:video/mp4;base64," + data.base64EncodedString()
        videoSummary = app.l10n.t("Vidéo jointe (\(mb) Mo)", "Video attached (\(mb) MB)")
        error = nil
    }

    // MARK: - The technical details

    private var diagnostics: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 8) {
                Button { includeDiagnostics.toggle() } label: {
                    Label(app.l10n.t("Détails techniques", "Technical details"), systemImage: includeDiagnostics ? "checkmark.circle.fill" : "circle")
                        .font(.ui(.footnote, .medium))
                        .foregroundColor(includeDiagnostics ? palette.textSecondary : palette.textMuted)
                }
                .buttonStyle(.plain)
                Spacer()
                if includeDiagnostics {
                    Button(showDiagnosticsPreview ? app.l10n.t("Masquer", "Hide") : app.l10n.t("Voir", "View")) { showDiagnosticsPreview.toggle() }
                        .font(.ui(.footnote, .semibold))
                        .foregroundColor(palette.textMuted)
                        .buttonStyle(.plain)
                }
            }
            if includeDiagnostics && showDiagnosticsPreview {
                Text(app.feedbackDiagnosticsSummary)
                    .font(.caption2.monospaced())
                    .foregroundColor(palette.textMuted)
                    .textSelection(.enabled)
                    .padding(10)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(palette.bg, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            }
        }
    }

    private func undoSend() {
        guard pending != nil else { return }
        pending?.cancel()
        pending = nil
        secondsLeft = 0
        sending = false
    }

    private func send() {
        guard canSend else { return }
        isComposerFocused = false
        sending = true
        error = nil
        pending = Task { @MainActor in
            defer {
                if !Task.isCancelled {
                    sending = false
                    pending = nil
                }
            }
            // Pressed while speaking: the end of the sentence is waited for.
            let whole = await dictation.finish()
            guard FeedbackSubmission.canSend(
                text: whole,
                sending: false,
                transcribing: false,
                hasManualShot: hasManualShot,
                hasMarkedShot: hasMarkedShot,
                hasVideo: videoDataURL != nil
            ) else { return }
            do {
                try await FeedbackSubmission.countdown { secondsLeft = $0 }
            } catch { return }
            guard !Task.isCancelled else { return }
            secondsLeft = 0
            pending = nil
            let ready = shots.compactMap(\.sent)
            // What was hidden never leaves bare.
            guard ready.count == shots.count else {
                error = app.l10n.t("Tes marques n'ont pas pu être appliquées : rien n'est parti.", "Your marks could not be applied: nothing was sent.")
                return
            }
            do {
                try await app.submitFeedback(text: whole, shotsData: ready, videoDataURL: videoDataURL, spoken: dictation.spokenUsed, includeDiagnostics: includeDiagnostics)
                dictation.clear()
                text = ""
                shots = []
                videoDataURL = nil
                videoSummary = nil
                dismiss()
            } catch {
                self.error = error.localizedDescription
            }
        }
    }
}

private struct FeedbackChip: ViewModifier {
    @Environment(\.rooftopPalette) private var palette
    let color: Color
    let edge: Color

    func body(content: Content) -> some View {
        content
            .foregroundColor(color)
            .padding(.horizontal, 13)
            .frame(minHeight: 32)
            .background(palette.surfaceElevated, in: Capsule())
            .overlay(Capsule().stroke(edge, lineWidth: 1))
            .padding(.vertical, 4)
            .contentShape(Rectangle())
    }
}

private struct DictationWaveBars: View {
    let level: Double
    let color: Color

    var body: some View {
        let weights: [Double] = [0.55, 1.0, 0.8, 0.45]
        HStack(spacing: 2) {
            ForEach(Array(weights.enumerated()), id: \.offset) { _, w in
                Capsule()
                    .fill(color)
                    .frame(width: 2.5, height: CGFloat(4.0 + min(1.0, max(0.0, level)) * w * 11.0))
            }
        }
        .frame(height: 15)
    }
}

private struct DayReleaseCard: Identifiable {
    var id: String { "\(date):\(newestVersion)" }
    let date: String
    let newestVersion: String
    let oldestVersion: String
    let title: String?
    let newItems: [String]
    let betterItems: [String]
    let fixedItems: [String]
}

/// Clean native SwiftUI What's New sheet: localized date first, Rooftop N badge, filters, day grouping, and honest offline retry.
public struct WhatsNewSheet: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette
    @Environment(\.dismiss) private var dismiss

    @State private var filter: String? = nil

    public init() {}

    private var groupedCards: [DayReleaseCard] {
        var cards: [DayReleaseCard] = []
        for entry in app.releaseNotes {
            let section = entry.localized(for: app.lang)
            let n = section.new ?? []
            let b = section.better ?? []
            let f = section.fixed ?? []
            if n.isEmpty && b.isEmpty && f.isEmpty { continue }
            if let last = cards.last, !entry.date.isEmpty, last.date == entry.date {
                let mergedNew = last.newItems + n.filter { !last.newItems.contains($0) }
                let mergedBetter = last.betterItems + b.filter { !last.betterItems.contains($0) }
                let mergedFixed = last.fixedItems + f.filter { !last.fixedItems.contains($0) }
                cards[cards.count - 1] = DayReleaseCard(
                    date: last.date,
                    newestVersion: last.newestVersion,
                    oldestVersion: entry.version,
                    title: last.title ?? section.title,
                    newItems: mergedNew,
                    betterItems: mergedBetter,
                    fixedItems: mergedFixed
                )
            } else {
                cards.append(
                    DayReleaseCard(
                        date: entry.date,
                        newestVersion: entry.version,
                        oldestVersion: entry.version,
                        title: section.title,
                        newItems: n,
                        betterItems: b,
                        fixedItems: f
                    )
                )
            }
        }
        return cards
    }

    private func formattedDate(_ iso: String) -> String {
        let parts = iso.split(separator: "-")
        guard parts.count == 3, let y = Int(parts[0]), let m = Int(parts[1]), let d = Int(parts[2]) else { return iso }
        var comps = DateComponents()
        comps.calendar = Calendar(identifier: .gregorian)
        comps.timeZone = TimeZone(secondsFromGMT: 0)
        comps.year = y
        comps.month = m
        comps.day = d
        comps.hour = 12
        guard let date = comps.date else { return iso }
        let fmt = DateFormatter()
        fmt.locale = Locale(identifier: app.lang.rawValue)
        fmt.timeZone = TimeZone(secondsFromGMT: 0)
        fmt.dateStyle = .medium
        fmt.timeStyle = .none
        return fmt.string(from: date)
    }

    public var body: some View {
        NavigationStack {
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 14) {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 8) {
                            filterPill(kind: nil, label: app.l10n.t("Tout", "All"), dot: nil)
                            filterPill(kind: "new", label: app.l10n.whatsNewAdded, dot: palette.success)
                            filterPill(kind: "better", label: app.l10n.whatsNewImproved, dot: palette.accent)
                            filterPill(kind: "fixed", label: app.l10n.whatsNewFixed, dot: palette.warning)
                        }
                    }

                    if groupedCards.isEmpty {
                        VStack(spacing: 12) {
                            if app.releaseNotesLoading {
                                ProgressView()
                            } else {
                                Text(app.l10n.t("Impossible de charger les nouveautés hors ligne.", "Couldn't load release notes offline."))
                                    .font(.ui(.subheadline))
                                    .foregroundColor(palette.textMuted)
                                    .multilineTextAlignment(.center)
                                Button(app.l10n.t("Réessayer", "Retry")) {
                                    Task { await app.refreshReleaseNotes() }
                                }
                                .buttonStyle(.bordered)
                            }
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 32)
                    } else {
                        ForEach(Array(groupedCards.enumerated()), id: \.element.id) { idx, card in
                            let showNew = (filter == nil || filter == "new") && !card.newItems.isEmpty
                            let showBetter = (filter == nil || filter == "better") && !card.betterItems.isEmpty
                            let showFixed = (filter == nil || filter == "fixed") && !card.fixedItems.isEmpty
                            if showNew || showBetter || showFixed {
                                let verLabel = card.newestVersion == card.oldestVersion
                                    ? "Rooftop \(card.newestVersion)"
                                    : "Rooftop \(card.oldestVersion) → \(card.newestVersion)"
                                VStack(alignment: .leading, spacing: 10) {
                                    HStack(spacing: 8) {
                                        Text(formattedDate(card.date))
                                            .font(.ui(.headline))
                                            .foregroundColor(palette.textPrimary)
                                        if idx == 0 {
                                            Text(app.l10n.t("Actuelle", "Latest"))
                                                .font(.ui(.caption2, .semibold))
                                                .foregroundColor(palette.success)
                                                .padding(.horizontal, 8)
                                                .padding(.vertical, 3)
                                                .background(palette.success.opacity(0.16), in: Capsule())
                                                .overlay(Capsule().stroke(palette.success.opacity(0.45), lineWidth: 1))
                                        }
                                        Spacer()
                                        Text(verLabel)
                                            .font(.caption.monospaced().weight(.semibold))
                                            .foregroundColor(palette.textSecondary)
                                            .padding(.horizontal, 8)
                                            .padding(.vertical, 3)
                                            .background(palette.surfaceElevated, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                                    }
                                    if let title = card.title, !title.isEmpty {
                                        Text(title)
                                            .font(.ui(.subheadline, .semibold))
                                            .foregroundColor(palette.textPrimary)
                                    }
                                    if showNew { changeGroup(label: app.l10n.whatsNewAdded, color: palette.success, items: card.newItems) }
                                    if showBetter { changeGroup(label: app.l10n.whatsNewImproved, color: palette.accent, items: card.betterItems) }
                                    if showFixed { changeGroup(label: app.l10n.whatsNewFixed, color: palette.warning, items: card.fixedItems) }
                                }
                                .padding(16)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .background(palette.surface, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                                .overlay(
                                    RoundedRectangle(cornerRadius: 16, style: .continuous)
                                        .stroke(idx == 0 ? palette.accent.opacity(0.5) : palette.border, lineWidth: 1)
                                )
                            }
                        }
                    }
                }
                .padding(16)
            }
            .background(palette.bg.ignoresSafeArea())
            .navigationTitle("\(app.l10n.whatsNew) · Rooftop \(RooftopConfig.appVersionString)")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button(app.l10n.done) { dismiss() }
                }
            }
            .task {
                if app.releaseNotes.isEmpty {
                    await app.refreshReleaseNotes()
                }
            }
        }
    }

    @ViewBuilder
    private func filterPill(kind: String?, label: String, dot: Color?) -> some View {
        let active = filter == kind
        Button {
            filter = kind
        } label: {
            HStack(spacing: 5) {
                if let dot {
                    Circle().fill(dot).frame(width: 6, height: 6)
                }
                Text(label)
                    .font(.ui(.caption, active ? .semibold : .medium))
                    .foregroundColor(active ? palette.textPrimary : palette.textSecondary)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 6)
            .background(active ? palette.accent.opacity(0.24) : palette.surface, in: Capsule())
            .overlay(Capsule().stroke(active ? palette.accent.opacity(0.6) : palette.border, lineWidth: 1))
        }
        .buttonStyle(.plain)
    }

    @ViewBuilder
    private func changeGroup(label: String, color: Color, items: [String]) -> some View {
        if !items.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 5) {
                    Circle().fill(color).frame(width: 6, height: 6)
                    Text(label)
                        .font(.ui(.caption2, .semibold))
                        .foregroundColor(color)
                }
                .padding(.horizontal, 8)
                .padding(.vertical, 3)
                .background(color.opacity(0.14), in: Capsule())
                .overlay(Capsule().stroke(color.opacity(0.35), lineWidth: 1))
                ForEach(items, id: \.self) { line in
                    HStack(alignment: .top, spacing: 8) {
                        Text("•")
                            .foregroundColor(palette.textMuted)
                        Text(line)
                            .font(.ui(.subheadline))
                            .foregroundColor(palette.textSecondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
        }
    }
}
