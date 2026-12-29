import AVFoundation
import ImageIO
import SwiftUI
import UIKit

/// The images and videos of a message, side by side, under the fingers.
struct MediaStage: UIViewRepresentable {
    let model: ViewerModel
    /// Changes when a file is asked again.
    let tries: Int
    let failed: Bool
    let onClose: () -> Void

    func makeUIView(context: Context) -> MediaStageView { MediaStageView(model: model, onClose: onClose) }
    func updateUIView(_ view: MediaStageView, context: Context) {
        view.again(tries)
        if failed { view.stopWaiting() }
    }
}

final class MediaStageView: UIView, UIGestureRecognizerDelegate {
    private static let gap: CGFloat = 24
    private let model: ViewerModel
    private let onClose: () -> Void
    private let dark = UIView()
    private let pan = UIPanGestureRecognizer()
    private var pages: [Int: MediaPage] = [:]
    private var axis: ViewerGesture.Axis?
    private var tries = 0
    private var size: CGSize = .zero

    init(model: ViewerModel, onClose: @escaping () -> Void) {
        self.model = model
        self.onClose = onClose
        super.init(frame: .zero)
        dark.backgroundColor = .black
        addSubview(dark)
        pan.maximumNumberOfTouches = 1
        pan.delegate = self
        pan.addTarget(self, action: #selector(panned))
        addGestureRecognizer(pan)
    }
    required init?(coder: NSCoder) { fatalError("made in code") }

    private var here: MediaPage? { pages[model.index] }
    private var zoom: CGFloat { here?.zoomScale ?? 1 }

    override func layoutSubviews() {
        super.layoutSubviews()
        guard bounds.size != size, bounds.width > 0 else { return }
        size = bounds.size
        dark.frame = bounds
        settle()
    }

    /// The file shown and its two neighbours, ready before they are swiped to; the others leave the memory.
    private func settle() {
        for i in model.album.files.indices {
            guard abs(i - model.index) <= 1 else { pages.removeValue(forKey: i)?.removeFromSuperview(); continue }
            if pages[i] == nil {
                let page = MediaPage(model.album.files[i], model: model)
                pages[i] = page
                addSubview(page)
                page.load()
            }
        }
        place(0)
        for (i, page) in pages { page.shown = i == model.index }
    }
    private func place(_ dx: CGFloat) {
        for (i, page) in pages {
            page.transform = .identity
            page.frame = CGRect(x: CGFloat(i - model.index) * (bounds.width + Self.gap) + dx, y: 0, width: bounds.width, height: bounds.height)
        }
    }

    func again(_ tries: Int) {
        guard tries != self.tries else { return }
        self.tries = tries
        here?.load()
    }

    func stopWaiting() { here?.stopWaiting() }

    override func gestureRecognizerShouldBegin(_ gesture: UIGestureRecognizer) -> Bool {
        guard gesture === pan else { return super.gestureRecognizerShouldBegin(gesture) }
        let way = pan.velocity(in: self)
        axis = ViewerGesture.axis(dx: way.x, dy: way.y, zoom: zoom)
        return axis != nil && here?.isZooming != true
    }

    /// At rest a page has nowhere to scroll: its own drag does nothing, and must not hold this one back.
    func gestureRecognizer(_ gesture: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
        gesture === pan && other === here?.panGestureRecognizer
    }

    @objc private func panned() {
        let moved = pan.translation(in: self), speed = pan.velocity(in: self)
        switch pan.state {
        case .began, .changed:
            model.pulled = axis == .vertical
            if axis == .sideways {
                place(ViewerGesture.pulled(moved.x, index: model.index, count: model.album.files.count, width: bounds.width))
            } else {
                let less = 1 - min(abs(moved.y) / 2400, 0.12)
                here?.transform = CGAffineTransform(translationX: 0, y: moved.y).scaledBy(x: less, y: less)
                dark.alpha = ViewerGesture.dark(dy: moved.y)
            }
        case .ended where axis == .sideways:
            turn(to: ViewerGesture.next(model.index, of: model.album.files.count, dx: moved.x, speed: speed.x, width: bounds.width, zoom: zoom), from: moved.x, speed: speed.x)
        case .ended where ViewerGesture.closes(dy: moved.y, speed: speed.y, zoom: zoom):
            UIView.animate(withDuration: still ? 0.15 : 0.22, delay: 0, options: .curveEaseOut) {
                if !self.still { self.here?.transform = CGAffineTransform(translationX: 0, y: moved.y < 0 ? -self.bounds.height : self.bounds.height) }
                self.here?.alpha = self.still ? 0 : 1
                self.dark.alpha = 0
            } completion: { _ in self.onClose() }
        default:
            if axis == .sideways { turn(to: model.index, from: 0, speed: 0) } else {
                spring(speed: speed.y / max(abs(moved.y), 1)) { self.here?.transform = .identity; self.dark.alpha = 1 }
                model.pulled = false
            }
        }
    }

    private var still: Bool { UIAccessibility.isReduceMotionEnabled }

    private func spring(speed: CGFloat, _ change: @escaping () -> Void, done: (() -> Void)? = nil) {
        if still { UIView.animate(withDuration: 0.15, animations: change) { _ in done?() }; return }
        UIView.animate(withDuration: 0.35, delay: 0, usingSpringWithDamping: 0.9, initialSpringVelocity: min(abs(speed), 12), options: [.allowUserInteraction, .beginFromCurrentState], animations: change) { _ in done?() }
    }

    private func turn(to next: Int, from dx: CGFloat, speed: CGFloat) {
        guard next != model.index else { spring(speed: 0) { self.place(0) }; return }
        // The page that comes is made before it moves, and the one that leaves goes back to its full size.
        let was = here
        model.go(to: next)
        settleKeeping(dx, from: was)
        spring(speed: speed / bounds.width) { self.place(0) }
        UIAccessibility.post(notification: .pageScrolled, argument: "\(next + 1) / \(model.album.files.count)")
    }
    private func settleKeeping(_ dx: CGFloat, from was: MediaPage?) {
        let old = was?.frame.origin.x ?? dx
        settle()
        // Where they were under the finger, the one that left still at its place.
        place(0)
        let shift = old - (was?.frame.origin.x ?? 0)
        pages.values.forEach { $0.frame.origin.x += shift }
        was?.rest()
    }

    // MARK: Without a finger's gesture

    override func accessibilityScroll(_ direction: UIAccessibilityScrollDirection) -> Bool {
        let next = model.index + (direction == .left || direction == .next ? 1 : direction == .right || direction == .previous ? -1 : 0)
        guard next != model.index, model.album.files.indices.contains(next) else { return false }
        turn(to: next, from: 0, speed: 0)
        return true
    }
    override func accessibilityPerformEscape() -> Bool { onClose(); return true }
}

/// One image or video. The system's own scroll view zooms it: around the fingers, and never past its edges.
final class MediaPage: UIScrollView, UIScrollViewDelegate {
    private let file: ViewerFile
    private let model: ViewerModel
    private let picture = StreamingAnimatedImageView()
    private let film = AVPlayerLayer()
    private let wait = UIActivityIndicatorView(style: .large)
    private var task: Task<Void, Never>?
    private var ready: NSKeyValueObservation?

    /// On the screen: a video or animated image plays only on the visible page.
    var shown = false {
        didSet {
            guard shown != oldValue else { return }
            if file.kind == .video {
                film.player = shown ? model.player : nil
            } else {
                picture.setPlaybackPaused(!shown)
            }
        }
    }

    init(_ file: ViewerFile, model: ViewerModel) {
        self.file = file
        self.model = model
        super.init(frame: .zero)
        delegate = self
        minimumZoomScale = 1
        maximumZoomScale = file.kind == .image ? ViewerGesture.mostZoom : 1
        showsVerticalScrollIndicator = false
        showsHorizontalScrollIndicator = false
        contentInsetAdjustmentBehavior = .never
        picture.contentMode = .scaleAspectFit
        picture.isUserInteractionEnabled = true
        picture.accessibilityIgnoresInvertColors = true
        picture.setPlaybackPaused(!shown)
        addSubview(picture)
        film.videoGravity = .resizeAspect
        picture.layer.addSublayer(film)
        wait.color = .white
        wait.hidesWhenStopped = true
        addSubview(wait)
        isAccessibilityElement = true
        accessibilityLabel = file.alt.flatMap { $0.isEmpty ? nil : $0 } ?? file.name
        accessibilityTraits = file.kind == .image ? .image : .startsMediaSession
        accessibilityIdentifier = "viewer.page"

        let once = UITapGestureRecognizer(target: self, action: #selector(tapped))
        addGestureRecognizer(once)
        if file.kind == .image {
            let twice = UITapGestureRecognizer(target: self, action: #selector(tappedTwice))
            twice.numberOfTapsRequired = 2
            addGestureRecognizer(twice)
            once.require(toFail: twice)
        }
    }
    required init?(coder: NSCoder) { fatalError("made in code") }
    deinit { task?.cancel() }

    private var full: CGSize = .zero
    override func layoutSubviews() {
        super.layoutSubviews()
        if bounds.size != full {
            // The phone turned: back to the whole picture.
            full = bounds.size
            zoomScale = 1
            fit()
        }
        center()
        wait.center = CGPoint(x: bounds.midX, y: bounds.midY)
    }
    /// The view that zooms is the picture alone, without the black around it: its edges stop at the screen's.
    private func fit() {
        var drawn = bounds.size
        if file.kind == .image, let seen = picture.image?.size, seen.width > 0, seen.height > 0 {
            let part = min(bounds.width / seen.width, bounds.height / seen.height)
            drawn = CGSize(width: seen.width * part, height: seen.height * part)
        }
        picture.frame = CGRect(origin: .zero, size: drawn)
        contentSize = drawn
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        film.frame = picture.bounds
        CATransaction.commit()
        center()
    }
    private func center() {
        picture.center = CGPoint(x: max(contentSize.width, bounds.width) / 2, y: max(contentSize.height, bounds.height) / 2)
    }

    func viewForZooming(in scrollView: UIScrollView) -> UIView? { file.kind == .image && picture.image != nil ? picture : nil }
    func scrollViewDidZoom(_ scrollView: UIScrollView) {
        center()
    }

    func stopWaiting() { wait.stopAnimating() }
    func rest() { if zoomScale != 1 { setZoomScale(1, animated: false) } }

    @objc private func tapped() {
        guard !UIAccessibility.isVoiceOverRunning else { return }
        model.bars.toggle()
    }
    @objc private func tappedTwice(_ tap: UITapGestureRecognizer) {
        guard picture.image != nil else { return }
        let calm = UIAccessibility.isReduceMotionEnabled
        if ViewerGesture.zoomed(zoomScale) { setZoomScale(1, animated: !calm); return }
        let to = ViewerGesture.offset(around: tap.location(in: picture), of: picture.bounds.size, screen: bounds.size)
        UIView.animate(withDuration: calm ? 0 : 0.3, delay: 0, options: [.curveEaseInOut, .allowUserInteraction]) {
            self.setZoomScale(ViewerGesture.tapZoom, animated: false)
            self.contentOffset = to
        }
    }

    // MARK: What is drawn

    func load() {
        task?.cancel()
        if picture.image == nil { quick() }
        guard file.kind == .image else {
            wait.startAnimating()
            ready = film.observe(\.isReadyForDisplay) { [weak self] film, _ in
                guard film.isReadyForDisplay else { return }
                Task { @MainActor in self?.wait.stopAnimating(); self?.picture.image = nil }
            }
            return
        }
        wait.startAnimating()
        task = Task { [weak self, file, model] in
            do {
                let url = try await model.files.file(file)
                let data = try await Task.detached(priority: .userInitiated) { try Data(contentsOf: url, options: .mappedIfSafe) }.value
                let moves = MediaPicture.moves(data)
                if moves {
                    let stream = await Task.detached(priority: .userInitiated) {
                        AnimatedImageDecoder.prepareStream(
                            data,
                            maxPixelSize: AnimatedImageDecoder.lightboxGifMaxPixelSize,
                            contentMode: .scaleAspectFit,
                            sourceURL: file.url
                        )
                    }.value
                    guard !Task.isCancelled, let self else { return }
                    self.wait.stopAnimating()
                    guard let stream else {
                        self.picture.configure(stream: nil, contentMode: .scaleAspectFit)
                        return model.fail(file, .noLook)
                    }
                    let was = self.zoomScale
                    self.picture.configure(stream: stream, contentMode: .scaleAspectFit)
                    self.picture.setPlaybackPaused(!self.shown)
                    if was == 1 { self.fit() }
                } else {
                    let drawn = await Task.detached(priority: .userInitiated) {
                        RooftopImageDecoder.downsample(data: data, maxPixelSize: RooftopImageDecoder.lightboxMaxPixelSize)
                    }.value
                    guard !Task.isCancelled, let self else { return }
                    self.wait.stopAnimating()
                    guard let drawn else {
                        self.picture.configure(stream: nil, contentMode: .scaleAspectFit)
                        return model.fail(file, .noLook)
                    }
                    self.picture.configure(stream: nil, contentMode: .scaleAspectFit)
                    self.show(drawn)
                }
            } catch {
                guard !Task.isCancelled, let self else { return }
                self.wait.stopAnimating()
                self.picture.configure(stream: nil, contentMode: .scaleAspectFit)
                model.fail(file, .missing, error)
            }
        }
    }

    /// What the conversation already drew, while the whole file comes.
    private func quick() {
        guard let url = file.kind == .image ? file.url : file.poster else { return }
        let small = RooftopImageCache.shared.image(for: url, maxPixelSize: RooftopImageDecoder.inlineChatMaxPixelSize) ?? RooftopImageCache.shared.image(for: url)
        if let small { show(small) }
    }
    private func show(_ image: UIImage) {
        let was = zoomScale
        picture.image = image
        if was == 1 { fit() }
    }
}

enum MediaPicture {
    /// More than one image, in a kind that plays them: a photo from a phone may hold several too.
    static func moves(_ data: Data) -> Bool {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil), CGImageSourceGetCount(source) > 1, let kind = CGImageSourceGetType(source) as String? else { return false }
        return ["com.compuserve.gif", "public.png", "org.webmproject.webp"].contains(kind)
    }
}
