import PDFKit
import QuickLook
import SwiftUI

/// The one window where a file is seen large: an image, a video, a PDF, a text. Its name on top, what one does with it below.
struct MediaViewer: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityReduceMotion) private var still
    @StateObject private var model: ViewerModel
    @State private var shown = false
    /// A document follows the finger from the top bar only: anywhere else, the finger scrolls it.
    @State private var drop: CGFloat = 0

    /// Always on black, whatever the theme of the app.
    private let palette = RooftopPalette.palette(for: .obsidian)

    init(album: ViewerAlbum, app: AppModel, serverBase: String?, isHome: Bool) {
        _model = StateObject(wrappedValue: ViewerModel(
            album: album,
            files: ViewerFiles { [weak app] id in await app?.loadDecryptedAttachment(fileID: id, serverBase: serverBase, isHome: isHome) },
            inCall: { [weak app] in app?.voice.session != nil },
            report: { [weak app] in app?.api.reportErrorAsync(whereTag: "viewer", message: $0) }
        ))
    }

    private var file: ViewerFile { model.file }
    private var bars: Bool { (model.bars || UIAccessibility.isVoiceOverRunning) && !model.pulled }

    var body: some View {
        ZStack {
            if file.kind.inAlbum {
                MediaStage(model: model, tries: model.tries, failed: model.trouble[file.id] != nil, onClose: leave).ignoresSafeArea()
            } else {
                Color.black.opacity(ViewerGesture.dark(dy: drop)).ignoresSafeArea()
                DocumentPane(model: model, palette: palette)
                    .padding(.top, bars ? 62 : 0)
                    .padding(.bottom, bars ? 84 : 0)
                    .offset(y: drop)
            }
            if let trouble = model.trouble[file.id] { problem(trouble) }
            VStack(spacing: 0) {
                top
                Spacer(minLength: 0)
                if let told = model.told {
                    Text(told)
                        .font(.ui(.subheadline, .semibold))
                        .padding(.horizontal, 16)
                        .padding(.vertical, 10)
                        .background(palette.surfaceHighlight, in: Capsule())
                        .padding(.bottom, 14)
                        .transition(.opacity)
                }
                bottom
            }
            .opacity(bars ? 1 : 0)
            .allowsHitTesting(bars)
        }
        .foregroundColor(.white)
        .animation(still ? nil : .easeOut(duration: 0.18), value: bars)
        .animation(.easeOut(duration: 0.18), value: model.told)
        .statusBarHidden(!bars)
        .opacity(shown ? 1 : 0)
        .background(ClearCover())
        .environment(\.colorScheme, .dark)
        .onAppear {
            withAnimation(.easeOut(duration: 0.2)) { shown = true }
            model.openVideo()
        }
        .onDisappear { model.leave() }
        .accessibilityAction(.escape) { close() }
    }

    private func close() {
        withAnimation(.easeOut(duration: 0.18)) { shown = false }
        Task {
            try? await Task.sleep(nanoseconds: 180_000_000)
            leave()
        }
    }
    /// It already left the screen: the system adds no slide of its own.
    private func leave() {
        var plain = Transaction()
        plain.disablesAnimations = true
        withTransaction(plain) { dismiss() }
    }

    // MARK: Its bars

    private var about: String {
        var all: [String] = []
        if let size = file.size { all.append(ByteCountFormatter.string(fromByteCount: size, countStyle: .file)) }
        if model.album.files.count > 1 {
            all.append(app.l10n.t("{0} sur {1}", "{0} of {1}").replacingOccurrences(of: "{0}", with: String(model.index + 1)).replacingOccurrences(of: "{1}", with: String(model.album.files.count)))
        }
        return all.joined(separator: " · ")
    }

    private var top: some View {
        HStack(spacing: 12) {
            Button(action: close) {
                Image(systemName: "xmark")
                    .font(.icon(size: 17, weight: .semibold))
                    .frame(width: 44, height: 44)
                    .background(.white.opacity(0.14), in: Circle())
                    .background(.black.opacity(0.45), in: Circle())
            }
            .accessibilityLabel(app.l10n.t("Fermer", "Close"))
            .accessibilityIdentifier("viewer.close")
            VStack(spacing: 1) {
                Text(file.named || file.kind != .image ? file.name : app.l10n.t("Image", "Image"))
                    .font(.ui(.callout, .semibold))
                    .lineLimit(1)
                    .truncationMode(.middle)
                if !about.isEmpty {
                    Text(about)
                        .font(.ui(.footnote))
                        .foregroundColor(palette.textMuted)
                        .monospacedDigit()
                        .accessibilityIdentifier("viewer.about")
                }
            }
            .frame(maxWidth: .infinity)
            .accessibilityElement(children: .combine)
            if file.isMarkdown, file.kind == .text, model.trouble[file.id] == nil {
                let raw = model.showRawMarkdown
                let label = raw ? app.l10n.t("Rendu", "Rendered") : app.l10n.t("Brut", "Raw")
                Button {
                    model.showRawMarkdown.toggle()
                } label: {
                    Image(systemName: raw ? "doc.richtext" : "chevron.left.forwardslash.chevron.right")
                        .font(.icon(size: 16, weight: .semibold))
                        .frame(width: 44, height: 44)
                        .background(.white.opacity(0.14), in: Circle())
                        .background(.black.opacity(0.45), in: Circle())
                }
                .accessibilityLabel(label)
                .accessibilityIdentifier("viewer.markdown.toggle")
            } else {
                Color.clear.frame(width: 44, height: 44)
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 6)
        .contentShape(Rectangle())
        .background(alignment: .top) { shade(.top).frame(height: 150) }
        .gesture(DragGesture(minimumDistance: 8)
            .onChanged { drop = max($0.translation.height, 0) }
            .onEnded { pull in
                // The system says where a throw would end: twice that way is its speed.
                let speed = 2 * (pull.predictedEndTranslation.height - pull.translation.height)
                if pull.translation.height > 0, ViewerGesture.closes(dy: pull.translation.height, speed: speed) { close() } else {
                    withAnimation(still ? .none : .spring(response: 0.3, dampingFraction: 0.85)) { drop = 0 }
                }
            }, including: file.kind.inAlbum ? .subviews : .all)
    }

    private func shade(_ edge: UnitPoint) -> some View {
        LinearGradient(colors: [.black.opacity(0.7), .clear], startPoint: edge, endPoint: edge == .top ? .bottom : .top)
            .ignoresSafeArea()
            .allowsHitTesting(false)
            .opacity(file.kind.inAlbum ? 1 : 0)
    }

    private var bottom: some View {
        VStack(spacing: 16) {
            if file.kind == .video {
                VideoBar(model: model, l10n: app.l10n, tint: palette.accentText)
            } else if model.album.files.count > 1 {
                HStack(spacing: 7) {
                    ForEach(model.album.files.indices, id: \.self) { i in
                        Circle().fill(.white.opacity(i == model.index ? 1 : 0.3)).frame(width: 7, height: 7)
                    }
                }
                .accessibilityHidden(true)
            } else if file.kind == .pdf, model.page.all > 0 {
                Text(verbatim: "\(model.page.now) / \(model.page.all)")
                    .font(.ui(.footnote, .semibold))
                    .monospacedDigit()
                    .padding(.horizontal, 14)
                    .padding(.vertical, 7)
                    .background(palette.surface.opacity(0.94), in: Capsule())
                    .overlay(Capsule().stroke(.white.opacity(0.16), lineWidth: 1))
                    .accessibilityIdentifier("viewer.pages")
            }
            HStack(spacing: 0) {
                if file.kind == .image || file.kind == .text, model.trouble[file.id] != .missing {
                    act(.copy, app.l10n.t("Copier", "Copy"), "square.on.square")
                }
                act(.save, app.l10n.save, "arrow.down.to.line")
                act(.share, app.l10n.t("Partager", "Share"), "square.and.arrow.up")
            }
            .frame(height: 62)
            .background(.white.opacity(0.11), in: Capsule())
            .background(.black.opacity(0.6), in: Capsule())
        }
        // A video and an image of the same message are not laid out in this order from right to left.
        .environment(\.layoutDirection, .leftToRight)
        .padding(.horizontal, 14)
        .padding(.bottom, 8)
        .background(alignment: .bottom) { shade(.bottom).frame(height: 230) }
    }

    private func act(_ one: ViewerModel.Act, _ name: String, _ icon: String) -> some View {
        Button {
            model.act(one, saved: app.l10n.t("Enregistré", "Saved"), copied: app.l10n.t("Copié", "Copied"), failed: app.l10n.t("Impossible de télécharger ce fichier", "Could not download this file"))
        } label: {
            VStack(spacing: 4) {
                ZStack {
                    if model.busy == one { ProgressView().tint(.white) } else { Image(systemName: icon).font(.icon(size: 19, weight: .medium)) }
                }
                .frame(height: 24)
                Text(name).font(.ui(.caption, .medium)).lineLimit(1).minimumScaleFactor(0.8)
            }
            .frame(maxWidth: .infinity)
            .frame(height: 62)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(name)
        .accessibilityIdentifier("viewer.\(one)")
    }

    private func problem(_ why: ViewerModel.Trouble) -> some View {
        let words: String = {
            switch why {
            case .missing: return app.l10n.t("Impossible de télécharger ce fichier", "Could not download this file")
            case .noLook: return app.l10n.t("Impossible d'afficher ce fichier", "Could not preview this file")
            case .tooLong: return app.l10n.t("Fichier trop volumineux pour l'aperçu, télécharge-le", "File too large to preview, download it instead")
            case .noPlay: return app.l10n.t("Impossible de lire cette vidéo ici, télécharge-la.", "Cannot play this video here, download it instead.")
            }
        }()
        return VStack(spacing: 14) {
            Text(words).font(.ui(.subheadline)).foregroundColor(palette.textSecondary).multilineTextAlignment(.center)
            if why == .missing {
                Button(app.l10n.t("Réessayer", "Retry")) { model.again() }
                    .font(.ui(.subheadline, .semibold))
                    .padding(.horizontal, 18)
                    .frame(height: 44)
                    .background(.white.opacity(0.14), in: Capsule())
            }
        }
        .padding(.horizontal, 32)
    }
}

/// A PDF, a text, or what the system draws: read from the file once it is on the phone.
private struct DocumentPane: View {
    @ObservedObject var model: ViewerModel
    let palette: RooftopPalette
    private enum Read { case pdf(PDFDocument), text(String), system(URL) }
    @State private var read: Read?

    var body: some View {
        ZStack {
            Color.clear.contentShape(Rectangle()).onTapGesture { model.bars.toggle() }
            switch read {
            case .pdf(let document): PDFPane(document: document, model: model)
            case .text(let words):
                Group {
                    if model.file.isMarkdown && !model.showRawMarkdown {
                        MarkdownPane(words: words, palette: palette) { model.bars.toggle() }
                    } else {
                        TextPane(words: words, ink: UIColor(palette.textPrimary)) { model.bars.toggle() }
                    }
                }
                    .background(palette.surface)
                    .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).stroke(palette.border, lineWidth: 1))
                    .padding(.horizontal, 12)
            case .system(let url): SystemPane(url: url)
            case nil: if model.trouble[model.file.id] == nil { ProgressView().tint(.white) }
            }
        }
        .task(id: model.tries) {
            let one = model.file
            guard read == nil else { return }
            do {
                let url = try await model.files.file(one)
                switch one.kind {
                case .pdf:
                    if let document = PDFDocument(url: url), document.pageCount > 0 || document.isLocked { read = .pdf(document) } else { model.fail(one, .noLook) }
                case .text:
                    if let words = try await Task.detached(operation: { try ViewerFiles.words(of: url) }).value { read = .text(words) } else { model.fail(one, .tooLong) }
                default:
                    if QLPreviewController.canPreview(url as NSURL) { read = .system(url) } else { model.fail(one, .noLook) }
                }
            } catch {
                if !Task.isCancelled { model.fail(one, .missing, error) }
            }
        }
    }
}

/// Play, where it is, how long, how fast, and its sound.
private struct VideoBar: View {
    @ObservedObject var model: ViewerModel
    let l10n: L10n
    let tint: Color

    private func said(_ seconds: Double) -> String { String(format: "%d:%02d", Int(seconds) / 60, Int(seconds) % 60) }
    private func said(_ speed: Float) -> String { "\(speed.formatted())×" }

    var body: some View {
        HStack(spacing: 8) {
            Button { model.playOrPause() } label: {
                Image(systemName: model.playing ? "pause.fill" : "play.fill").font(.icon(size: 19)).frame(width: 36, height: 44).contentShape(Rectangle())
            }
            .accessibilityLabel(model.playing ? l10n.t("Mettre en pause", "Pause video") : l10n.t("Lire la vidéo", "Play video"))
            .accessibilityIdentifier("viewer.play")
            Text(verbatim: said(model.time)).accessibilityIdentifier("viewer.time")
            Slider(value: Binding(get: { min(model.time, max(model.length, 0.1)) }, set: { model.seek($0) }), in: 0...max(model.length, 0.1))
                .tint(tint)
                .disabled(model.length == 0)
                .accessibilityIdentifier("viewer.seek")
            Text(verbatim: said(model.length))
            Menu {
                ForEach([0.5, 1, 1.25, 1.5, 2] as [Float], id: \.self) { one in
                    Button { model.set(speed: one) } label: {
                        if one == model.speed { Label(said(one), systemImage: "checkmark") } else { Text(verbatim: said(one)) }
                    }
                }
            } label: {
                Text(verbatim: said(model.speed)).frame(minWidth: 34, minHeight: 44).contentShape(Rectangle())
            }
            .accessibilityLabel(l10n.t("Vitesse de lecture", "Playback speed"))
            .accessibilityValue(said(model.speed))
            Button { model.turnSound() } label: {
                Image(systemName: model.muted ? "speaker.slash.fill" : "speaker.wave.2.fill").font(.icon(size: 16)).frame(width: 36, height: 44).contentShape(Rectangle())
            }
            .accessibilityLabel(model.muted ? l10n.t("Remettre le son", "Turn the sound on") : l10n.t("Enlever le son", "Turn the sound off"))
        }
        .font(.ui(.footnote, .semibold))
        .monospacedDigit()
        .buttonStyle(.plain)
        .padding(.horizontal, 6)
    }
}

/// The conversation stays behind while a picture is pulled away.
private struct ClearCover: UIViewRepresentable {
    final class Backdrop: UIView {
        override func didMoveToWindow() {
            super.didMoveToWindow()
            var over = superview
            while let one = over, !(one is UIWindow), one.next as? UIViewController == nil { one.backgroundColor = .clear; over = one.superview }
            over?.backgroundColor = .clear
        }
    }
    func makeUIView(context: Context) -> Backdrop { Backdrop() }
    func updateUIView(_ view: Backdrop, context: Context) {}
}
