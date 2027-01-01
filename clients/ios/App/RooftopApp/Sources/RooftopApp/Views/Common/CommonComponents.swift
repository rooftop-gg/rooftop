import AVKit
import ImageIO
import SwiftUI
import UIKit

// MARK: - Off-Main-Thread Streaming Animated GIF / WebP Engine (Zero UI Freeze, Bounded RAM)

/// Prepared metadata + Frame 0 for a GIF / animated WebP / APNG stream.
/// Subsequent frames are decoded lazily one at a time on `StreamingAnimatedImageView.decodeQueue`
/// so a 100-frame GIF holds at most 2 downsampled frames in RAM and never blocks the main thread.
public final class AnimatedImageStream: @unchecked Sendable {
    public let source: CGImageSource
    public let delays: [Double]
    public let maxPixelSize: CGFloat
    public let firstFrame: UIImage
    public let sourceURL: URL?

    public var frameCount: Int { delays.count }

    public init(source: CGImageSource, delays: [Double], maxPixelSize: CGFloat, firstFrame: UIImage, sourceURL: URL? = nil) {
        self.source = source
        self.delays = delays
        self.maxPixelSize = maxPixelSize
        self.firstFrame = firstFrame
        self.sourceURL = sourceURL
    }
}

public enum AnimatedImageDecoder {
    /// Default max pixel size for inline chat GIFs (~240pt @ 2x = 480px -> crisp and <1 MB/frame).
    public static let inlineGifMaxPixelSize: CGFloat = 480
    /// Compact pixel cap for multi-tile GIF picker grids (~120pt @ 2x = 240px).
    public static let pickerGifMaxPixelSize: CGFloat = 240
    /// Fullscreen viewer pixel cap (sharp without 4K frame OOM spikes).
    public static let lightboxGifMaxPixelSize: CGFloat = 1080
    /// Upper bound on animated aspect-fill upscaling so tall 9:16 GIFs stay crisp without OOM.
    public static let aspectFillAnimatedCap: CGFloat = 1200

    /// Computes the optimal ImageIO thumbnail cap:
    /// - Static single-frame assets (e.g. static WebP photos) use at least `inlineChatMaxPixelSize` (780 px).
    /// - Animated `.scaleAspectFill` frames scale the longest-side cap so the short side fills `targetPixelSize`.
    /// - Never upscales beyond the source's native pixel dimensions.
    public static func effectiveMaxPixelSize(
        frameCount: Int,
        sourceSize: CGSize,
        baseMaxPixelSize: CGFloat,
        contentMode: UIView.ContentMode,
        targetPixelSize: CGSize?
    ) -> CGFloat {
        let srcLong = max(sourceSize.width, sourceSize.height)
        if frameCount <= 1 {
            let staticCap = max(baseMaxPixelSize, RooftopImageDecoder.inlineChatMaxPixelSize)
            return srcLong > 0 ? min(srcLong, staticCap) : staticCap
        }
        guard contentMode == .scaleAspectFill,
              let target = targetPixelSize,
              sourceSize.width > 0, sourceSize.height > 0,
              target.width > 0, target.height > 0 else {
            return srcLong > 0 ? min(srcLong, baseMaxPixelSize) : baseMaxPixelSize
        }
        let fillScale = max(target.width / sourceSize.width, target.height / sourceSize.height)
        let needed = ceil(fillScale * srcLong)
        let upper = min(srcLong, max(baseMaxPixelSize, aspectFillAnimatedCap))
        return min(max(baseMaxPixelSize, needed), upper)
    }

    private static func sourcePixelSize(source: CGImageSource) -> CGSize {
        guard let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let w = props[kCGImagePropertyPixelWidth] as? CGFloat,
              let h = props[kCGImagePropertyPixelHeight] as? CGFloat,
              w > 0, h > 0 else {
            return .zero
        }
        return CGSize(width: w, height: h)
    }

    /// Parses container metadata and decodes ONLY Frame 0 off-main-thread, downsampled and
    /// pre-rasterized (`kCGImageSourceShouldCacheImmediately: true`) so CoreAnimation incurs
    /// zero main-thread decode latency on display.
    public static func prepareStream(
        _ data: Data,
        maxPixelSize: CGFloat = inlineGifMaxPixelSize,
        contentMode: UIView.ContentMode = .scaleAspectFit,
        targetPixelSize: CGSize? = nil,
        sourceURL: URL? = nil
    ) -> AnimatedImageStream? {
        guard !data.isEmpty else { return nil }
        let sourceOpts: [CFString: Any] = [kCGImageSourceShouldCache: false]
        guard let source = CGImageSourceCreateWithData(data as CFData, sourceOpts as CFDictionary) else {
            return nil
        }
        let count = CGImageSourceGetCount(source)
        guard count > 0 else { return nil }
        let srcSize = sourcePixelSize(source: source)
        let resolvedCap = effectiveMaxPixelSize(
            frameCount: count,
            sourceSize: srcSize,
            baseMaxPixelSize: maxPixelSize,
            contentMode: contentMode,
            targetPixelSize: targetPixelSize
        )
        guard let first = decodeFrame(source: source, index: 0, maxPixelSize: resolvedCap) else {
            return nil
        }
        var delays: [Double] = []
        delays.reserveCapacity(count)
        for i in 0..<count {
            delays.append(frameDuration(source: source, index: i))
        }
        return AnimatedImageStream(
            source: source,
            delays: delays,
            maxPixelSize: resolvedCap,
            firstFrame: first,
            sourceURL: sourceURL
        )
    }

    /// Decodes and downsamples a single frame off-main-thread with immediate rasterization.
    public static func decodeFrame(source: CGImageSource, index: Int, maxPixelSize: CGFloat) -> UIImage? {
        let limit = max(1, Int(maxPixelSize.rounded()))
        let thumbOpts: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: limit,
        ]
        if let cg = CGImageSourceCreateThumbnailAtIndex(source, index, thumbOpts as CFDictionary) {
            return UIImage(cgImage: cg)
        }
        guard let cg = CGImageSourceCreateImageAtIndex(source, index, nil) else { return nil }
        return UIImage(cgImage: cg)
    }

    /// Downsampled multi-frame `UIImage` fallback (kept bounded for non-streaming callers).
    public static func decode(_ data: Data, maxPixelSize: CGFloat = inlineGifMaxPixelSize) -> UIImage? {
        guard !data.isEmpty else { return nil }
        let sourceOpts: [CFString: Any] = [kCGImageSourceShouldCache: false]
        guard let source = CGImageSourceCreateWithData(data as CFData, sourceOpts as CFDictionary) else {
            return RooftopImageDecoder.downsample(data: data, maxPixelSize: maxPixelSize)
        }
        let count = CGImageSourceGetCount(source)
        guard count > 1 else {
            let cap = effectiveMaxPixelSize(
                frameCount: 1,
                sourceSize: sourcePixelSize(source: source),
                baseMaxPixelSize: maxPixelSize,
                contentMode: .scaleAspectFit,
                targetPixelSize: nil
            )
            return decodeFrame(source: source, index: 0, maxPixelSize: cap)
        }
        var images: [UIImage] = []
        var totalDuration: Double = 0
        let maxFrames = min(count, 60)
        images.reserveCapacity(maxFrames)
        for i in 0..<maxFrames {
            guard let frame = decodeFrame(source: source, index: i, maxPixelSize: maxPixelSize) else { continue }
            totalDuration += frameDuration(source: source, index: i)
            images.append(frame)
        }
        guard !images.isEmpty else { return decodeFrame(source: source, index: 0, maxPixelSize: maxPixelSize) }
        return UIImage.animatedImage(with: images, duration: max(0.1, totalDuration))
    }

    public static func frameDuration(source: CGImageSource, index: Int) -> Double {
        guard let props = CGImageSourceCopyPropertiesAtIndex(source, index, nil) as? [CFString: Any] else {
            return 0.1
        }
        if let gif = props[kCGImagePropertyGIFDictionary] as? [CFString: Any] {
            if let unclamped = gif[kCGImagePropertyGIFUnclampedDelayTime] as? Double, unclamped >= 0.02 { return unclamped }
            if let delay = gif[kCGImagePropertyGIFDelayTime] as? Double, delay >= 0.02 { return delay }
        }
        if let webp = props[kCGImagePropertyWebPDictionary] as? [CFString: Any] {
            if let unclamped = webp[kCGImagePropertyWebPUnclampedDelayTime] as? Double, unclamped >= 0.02 { return unclamped }
            if let delay = webp[kCGImagePropertyWebPDelayTime] as? Double, delay >= 0.02 { return delay }
        }
        if let png = props[kCGImagePropertyPNGDictionary] as? [CFString: Any] {
            if let unclamped = png[kCGImagePropertyAPNGUnclampedDelayTime] as? Double, unclamped >= 0.02 { return unclamped }
            if let delay = png[kCGImagePropertyAPNGDelayTime] as? Double, delay >= 0.02 { return delay }
        }
        return 0.1
    }
}

/// Bounded cache of compact compressed GIF/WebP bytes (never 100-frame uncompressed RGBA bitmaps).
public final class RooftopAnimatedDataCache: @unchecked Sendable {
    public static let maxAssetBytes = 24 * 1024 * 1024
    public static let shared = RooftopAnimatedDataCache()
    private let cache = NSCache<NSString, NSData>()

    public init(countLimit: Int = 80, totalCostLimit: Int = RooftopAnimatedDataCache.maxAssetBytes) {
        cache.countLimit = countLimit
        cache.totalCostLimit = totalCostLimit
    }

    public func data(for url: URL) -> Data? {
        cache.object(forKey: url.absoluteString as NSString) as Data?
    }

    public func insert(_ data: Data, for url: URL) {
        guard !data.isEmpty, data.count <= Self.maxAssetBytes else { return }
        cache.setObject(data as NSData, forKey: url.absoluteString as NSString, cost: data.count)
    }

    public func removeAll() {
        cache.removeAllObjects()
    }
}

private final class OnceFlag: @unchecked Sendable {
    private let lock = NSLock()
    private var done = false

    func claim() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        if done { return false }
        done = true
        return true
    }
}

/// Deduplicates concurrent animated-image downloads across chat bubbles and picker tiles,
/// and cancels the underlying network request as soon as the last waiter leaves.
public actor AnimatedMediaLoader {
    public static let shared = AnimatedMediaLoader()
    public typealias FetchHandler = @Sendable (URL) async throws -> Data?

    private struct Entry {
        let id: UUID
        let task: Task<Data?, Never>
        var waiters: Int
    }

    private let cache: RooftopAnimatedDataCache
    private let fetcher: FetchHandler
    private var inFlight: [URL: Entry] = [:]

    public init(
        cache: RooftopAnimatedDataCache = .shared,
        fetcher: FetchHandler? = nil
    ) {
        self.cache = cache
        self.fetcher = fetcher ?? { url in try await AnimatedMediaLoader.defaultFetch(url) }
    }

    private static func defaultFetch(_ url: URL) async throws -> Data? {
        try await CappedDownload.shared.data(from: url, upTo: RooftopAnimatedDataCache.maxAssetBytes)
    }

    public func data(for url: URL) async -> Data? {
        if let cached = cache.data(for: url) {
            return cached
        }
        let entryID: UUID
        let task: Task<Data?, Never>
        if var existing = inFlight[url] {
            existing.waiters += 1
            inFlight[url] = existing
            entryID = existing.id
            task = existing.task
        } else {
            let id = UUID()
            let fetch = self.fetcher
            let cacheRef = self.cache
            let created = Task<Data?, Never> {
                do {
                    guard let raw = try await fetch(url),
                          !Task.isCancelled,
                          !raw.isEmpty,
                          raw.count <= RooftopAnimatedDataCache.maxAssetBytes else { return nil }
                    cacheRef.insert(raw, for: url)
                    return raw
                } catch {
                    return nil
                }
            }
            inFlight[url] = Entry(id: id, task: created, waiters: 1)
            entryID = id
            task = created
        }

        let released = OnceFlag()
        return await withTaskCancellationHandler {
            let result = await task.value
            if released.claim() {
                releaseWaiter(url: url, entryID: entryID)
            }
            return result
        } onCancel: {
            if released.claim() {
                Task { await self.releaseWaiter(url: url, entryID: entryID) }
            }
        }
    }

    private func releaseWaiter(url: URL, entryID: UUID) {
        guard var entry = inFlight[url], entry.id == entryID else { return }
        entry.waiters -= 1
        if entry.waiters <= 0 {
            entry.task.cancel()
            inFlight[url] = nil
        } else {
            inFlight[url] = entry
        }
    }
}

private final class DisplayLinkProxy: NSObject {
    weak var target: StreamingAnimatedImageView?
    init(_ target: StreamingAnimatedImageView) { self.target = target }
    @objc func tick(_ link: CADisplayLink) {
        MainActor.assumeIsolated {
            target?.onDisplayLinkTick(link)
        }
    }
}

/// UIKit image view that streams animated GIF/WebP/APNG frames one-by-one on a background serial queue,
/// keeping at most 2 downsampled frames in RAM and pausing automatically when off-screen or backgrounded.
@MainActor
public final class StreamingAnimatedImageView: UIImageView {
    private static let decodeQueue = DispatchQueue(label: "gg.rooftop.animated-image.decode", qos: .userInitiated)

    private var stream: AnimatedImageStream?
    private var currentIndex: Int = 0
    private var elapsed: Double = 0
    private var prefetchedFrame: (index: Int, image: UIImage)?
    private var prefetchInFlight: Bool = false
    private var failedIndices: Set<Int> = []
    private var generation: UInt64 = 0
    private var displayLink: CADisplayLink?
    private var isAppBackgrounded: Bool = false
    private var isExternallyPaused: Bool = false

    public override init(frame: CGRect = .zero) {
        super.init(frame: frame)
        clipsToBounds = true
        setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        setContentCompressionResistancePriority(.defaultLow, for: .vertical)
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleDidEnterBackground),
            name: UIApplication.didEnterBackgroundNotification,
            object: nil
        )
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleWillEnterForeground),
            name: UIApplication.willEnterForegroundNotification,
            object: nil
        )
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) not supported") }

    deinit {
        NotificationCenter.default.removeObserver(self)
        displayLink?.invalidate()
    }

    public func configure(stream: AnimatedImageStream?, contentMode: UIView.ContentMode) {
        self.contentMode = contentMode
        if self.stream === stream { return }
        stopPlayback(clearPrefetch: true)
        generation &+= 1
        self.stream = stream
        currentIndex = 0
        elapsed = 0
        failedIndices.removeAll()
        image = stream?.firstFrame
        updatePlaybackState()
    }

    public func setPlaybackPaused(_ paused: Bool) {
        guard isExternallyPaused != paused else { return }
        isExternallyPaused = paused
        updatePlaybackState()
    }

    public override func didMoveToWindow() {
        super.didMoveToWindow()
        updatePlaybackState()
    }

    @objc private func handleDidEnterBackground() {
        isAppBackgrounded = true
        stopPlayback(clearPrefetch: true)
    }

    @objc private func handleWillEnterForeground() {
        isAppBackgrounded = false
        updatePlaybackState()
    }

    private func updatePlaybackState() {
        guard window != nil,
              !isAppBackgrounded,
              !isExternallyPaused,
              let stream,
              stream.frameCount > 1,
              failedIndices.count < stream.frameCount else {
            stopPlayback(clearPrefetch: true)
            return
        }
        if displayLink == nil {
            let link = CADisplayLink(target: DisplayLinkProxy(self), selector: #selector(DisplayLinkProxy.tick(_:)))
            let minDelay = stream.delays.min() ?? 0.1
            let targetFps = min(60, max(15, Float((1.0 / max(0.016, minDelay)).rounded(.up))))
            link.preferredFrameRateRange = CAFrameRateRange(minimum: 15, maximum: targetFps, preferred: targetFps)
            link.add(to: .main, forMode: .common)
            displayLink = link
        }
        schedulePrefetchIfNeeded()
    }

    private func stopPlayback(clearPrefetch: Bool) {
        displayLink?.invalidate()
        displayLink = nil
        if clearPrefetch {
            prefetchedFrame = nil
            prefetchInFlight = false
        }
    }

    private func nextValidIndex(after index: Int, count: Int) -> Int? {
        guard count > 1 else { return nil }
        for offset in 1...count {
            let candidate = (index + offset) % count
            if !failedIndices.contains(candidate) {
                return candidate
            }
        }
        return nil
    }

    fileprivate func onDisplayLinkTick(_ link: CADisplayLink) {
        let step = min(max(0, link.targetTimestamp - link.timestamp), 0.25)
        advanceClock(by: step)
    }

    /// Exposed internally for deterministic unit testing of carryover timing & failed-frame skipping.
    internal func advanceClock(by step: Double) {
        guard let stream, stream.frameCount > 1, !isAppBackgrounded, !isExternallyPaused else {
            stopPlayback(clearPrefetch: true)
            return
        }
        guard let nextIndex = nextValidIndex(after: currentIndex, count: stream.frameCount) else {
            stopPlayback(clearPrefetch: true)
            return
        }
        elapsed += step
        let targetDelay = stream.delays[currentIndex]
        guard elapsed + 0.001 >= targetDelay else {
            schedulePrefetchIfNeeded()
            return
        }
        if let ready = prefetchedFrame, ready.index == nextIndex {
            image = ready.image
            currentIndex = nextIndex
            let nextDelay = stream.delays[nextIndex]
            elapsed = min(max(0, elapsed - targetDelay), nextDelay)
            prefetchedFrame = nil
            schedulePrefetchIfNeeded()
        } else {
            // Decode still in progress on background queue: keep UI smooth and wait for next tick.
            schedulePrefetchIfNeeded()
        }
    }

    private func schedulePrefetchIfNeeded() {
        guard let stream, stream.frameCount > 1, !prefetchInFlight else { return }
        guard let nextIndex = nextValidIndex(after: currentIndex, count: stream.frameCount) else {
            stopPlayback(clearPrefetch: true)
            return
        }
        if prefetchedFrame?.index == nextIndex { return }
        prefetchInFlight = true
        let gen = generation
        let capturedStream = stream
        Self.decodeQueue.async { [weak self] in
            let decoded = AnimatedImageDecoder.decodeFrame(
                source: capturedStream.source,
                index: nextIndex,
                maxPixelSize: capturedStream.maxPixelSize
            )
            Task { @MainActor [weak self] in
                guard let self, self.generation == gen else { return }
                self.prefetchInFlight = false
                if let decoded {
                    self.prefetchedFrame = (nextIndex, decoded)
                } else {
                    self.failedIndices.insert(nextIndex)
                    if self.failedIndices.count >= capturedStream.frameCount {
                        self.stopPlayback(clearPrefetch: true)
                    } else {
                        self.schedulePrefetchIfNeeded()
                    }
                }
            }
        }
    }
}

public struct AnimatedRemoteImageView: View {
    public let url: URL?
    public let contentMode: UIView.ContentMode
    public let maxPixelSize: CGFloat
    public let targetPointSize: CGSize?

    @State private var stream: AnimatedImageStream?
    @State private var previewImage: UIImage?
    @State private var failed: Bool = false
    @Environment(\.rooftopPalette) private var palette
    @Environment(\.displayScale) private var displayScale

    public init(
        url: URL?,
        contentMode: UIView.ContentMode = .scaleAspectFit,
        maxPixelSize: CGFloat = AnimatedImageDecoder.inlineGifMaxPixelSize,
        targetPointSize: CGSize? = nil
    ) {
        self.url = url
        self.contentMode = contentMode
        self.maxPixelSize = maxPixelSize
        self.targetPointSize = targetPointSize
        if let url, let cached = RooftopImageCache.shared.image(for: url) {
            self._previewImage = State(initialValue: cached)
        }
    }

    @State private var retryNonce = 0

    private var taskKey: String {
        let tw = Int((targetPointSize?.width ?? 0).rounded())
        let th = Int((targetPointSize?.height ?? 0).rounded())
        return "\(url?.absoluteString ?? "")#\(Int(maxPixelSize.rounded()))#\(tw)x\(th)#\(retryNonce)"
    }

    public var body: some View {
        Group {
            if let stream {
                StreamingAnimatedImageContainer(stream: stream, contentMode: contentMode)
            } else if let previewImage {
                UIKitImageContainer(image: previewImage, contentMode: contentMode)
            } else if failed {
                Button {
                    failed = false
                    retryNonce += 1
                } label: {
                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                        .fill(palette.surfaceElevated)
                        .overlay(
                            VStack(spacing: 4) {
                                Image(systemName: "arrow.clockwise")
                                    .font(.icon(size: 16, weight: .semibold))
                                    .foregroundColor(palette.textMuted)
                            }
                        )
                }
                .buttonStyle(.plain)
            } else {
                MediaSkeletonPlaceholder(cornerRadius: 12)
            }
        }
        .task(id: taskKey) {
            guard let url else {
                stream = nil
                previewImage = nil
                failed = false
                return
            }
            if stream?.sourceURL == url {
                return
            }
            // Clear stale stream from previous URL and restore instant cached Frame 0 when available.
            stream = nil
            failed = false
            previewImage = RooftopImageCache.shared.image(for: url)

            guard let data = await AnimatedMediaLoader.shared.data(for: url) else {
                if !Task.isCancelled { failed = (previewImage == nil) }
                return
            }
            guard !Task.isCancelled else { return }

            let cap = maxPixelSize
            let mode = contentMode
            let targetPx = targetPointSize.map {
                CGSize(width: $0.width * displayScale, height: $0.height * displayScale)
            }
            let prepared = await Task.detached(priority: .userInitiated) {
                AnimatedImageDecoder.prepareStream(
                    data,
                    maxPixelSize: cap,
                    contentMode: mode,
                    targetPixelSize: targetPx,
                    sourceURL: url
                )
            }.value
            guard !Task.isCancelled else { return }
            guard let prepared else {
                failed = (previewImage == nil)
                return
            }
            // Cache Frame 0 under the default key so scroll recycling and fullscreen `MediaStage.quick()`
            // display immediately without spinners.
            RooftopImageCache.shared.insert(prepared.firstFrame, for: url)
            previewImage = prepared.firstFrame
            stream = prepared
        }
    }
}

public struct StreamingAnimatedImageContainer: UIViewRepresentable {
    public let stream: AnimatedImageStream
    public let contentMode: UIView.ContentMode

    public init(stream: AnimatedImageStream, contentMode: UIView.ContentMode = .scaleAspectFit) {
        self.stream = stream
        self.contentMode = contentMode
    }

    public func makeUIView(context: Context) -> StreamingAnimatedImageView {
        let iv = StreamingAnimatedImageView()
        iv.configure(stream: stream, contentMode: contentMode)
        return iv
    }

    public func updateUIView(_ uiView: StreamingAnimatedImageView, context: Context) {
        uiView.configure(stream: stream, contentMode: contentMode)
    }

    public static func dismantleUIView(_ uiView: StreamingAnimatedImageView, coordinator: ()) {
        uiView.configure(stream: nil, contentMode: uiView.contentMode)
    }
}

public struct UIKitImageContainer: UIViewRepresentable {
    public let image: UIImage
    public let contentMode: UIView.ContentMode

    public init(image: UIImage, contentMode: UIView.ContentMode = .scaleAspectFit) {
        self.image = image
        self.contentMode = contentMode
    }

    public func makeUIView(context: Context) -> UIImageView {
        let iv = UIImageView()
        iv.clipsToBounds = true
        iv.contentMode = contentMode
        iv.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        iv.setContentCompressionResistancePriority(.defaultLow, for: .vertical)
        iv.image = image
        return iv
    }

    public func updateUIView(_ uiView: UIImageView, context: Context) {
        if uiView.image !== image { uiView.image = image }
        uiView.contentMode = contentMode
    }
}

// MARK: - Off-Main-Thread ImageIO Downsampling & Bounded Cache (Zero Multi-Photo Lag)

public enum RooftopImageDecoder {
    /// Max pixel dimension for inline chat photos (~260pt @ 3x Retina = 780px -> ~1-2 MB decoded).
    public static let inlineChatMaxPixelSize: CGFloat = 780
    /// Max pixel dimension for avatars (~64pt @ 3x = 192px).
    public static let avatarMaxPixelSize: CGFloat = 192
    /// Max pixel dimension for fullscreen pinch-to-zoom lightbox (crisp without 48MP OOM spikes).
    public static let lightboxMaxPixelSize: CGFloat = 3072

    /// Decodes and downsamples raw image bytes using ImageIO without allocating the full source bitmap.
    public static func downsample(data: Data, maxPixelSize: CGFloat) -> UIImage? {
        guard !data.isEmpty else { return nil }
        let limit = max(1, Int(maxPixelSize.rounded()))
        let sourceOpts: [CFString: Any] = [kCGImageSourceShouldCache: false]
        if let source = CGImageSourceCreateWithData(data as CFData, sourceOpts as CFDictionary) {
            let thumbOpts: [CFString: Any] = [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceShouldCacheImmediately: true,
                kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceThumbnailMaxPixelSize: limit,
            ]
            if let cgImage = CGImageSourceCreateThumbnailAtIndex(source, 0, thumbOpts as CFDictionary) {
                return UIImage(cgImage: cgImage)
            }
        }
        return UIImage(data: data)
    }

    /// True uncompressed RGBA memory cost in bytes for NSCache accounting (including multi-frame images).
    public static func bitmapByteCost(of image: UIImage) -> Int {
        if let frames = image.images, !frames.isEmpty {
            let perFrame: Int
            if let cg = frames[0].cgImage {
                perFrame = max(1, cg.bytesPerRow * cg.height)
            } else {
                perFrame = max(1, Int(image.size.width * image.size.height * image.scale * image.scale * 4))
            }
            return max(1, perFrame * frames.count)
        }
        if let cg = image.cgImage {
            return max(1, cg.bytesPerRow * cg.height)
        }
        return max(1, Int(image.size.width * image.size.height * image.scale * image.scale * 4))
    }
}

public final class RooftopImageCache: @unchecked Sendable {
    public static let shared = RooftopImageCache()
    private let cache = NSCache<NSString, UIImage>()

    private init() {
        cache.countLimit = 120
        cache.totalCostLimit = 40 * 1024 * 1024 // 40 MB hard bound
    }

    public static func cacheKey(for url: URL, maxPixelSize: CGFloat? = nil) -> NSString {
        let px = maxPixelSize.map { Int(max(1, $0.rounded())) } ?? 0
        return "\(url.absoluteString)#\(px)" as NSString
    }

    public func image(for url: URL, maxPixelSize: CGFloat? = nil) -> UIImage? {
        cache.object(forKey: Self.cacheKey(for: url, maxPixelSize: maxPixelSize))
    }

    public func insert(_ image: UIImage, for url: URL, maxPixelSize: CGFloat? = nil) {
        let cost = RooftopImageDecoder.bitmapByteCost(of: image)
        cache.setObject(image, forKey: Self.cacheKey(for: url, maxPixelSize: maxPixelSize), cost: cost)
    }

    public func removeAll() {
        cache.removeAllObjects()
    }
}

public struct CachedAsyncImage<Content: View, Placeholder: View>: View {
    public let url: URL?
    public let maxPixelSize: CGFloat?
    /// Fetched by the loader of the moving pictures: once for all who ask, never above its size limit.
    public let shared: Bool
    @ViewBuilder public let content: (Image) -> Content
    @ViewBuilder public let placeholder: () -> Placeholder

    @Environment(\.rooftopPalette) private var palette
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var loaded: UIImage?
    @State private var fromCache: Bool
    @State private var revealed: Bool
    @State private var failed = false
    @State private var retryNonce = 0

    public init(
        url: URL?,
        maxPixelSize: CGFloat? = nil,
        shared: Bool = false,
        @ViewBuilder content: @escaping (Image) -> Content,
        @ViewBuilder placeholder: @escaping () -> Placeholder
    ) {
        self.url = url
        self.maxPixelSize = maxPixelSize
        self.shared = shared
        self.content = content
        self.placeholder = placeholder
        if let url, let cached = RooftopImageCache.shared.image(for: url, maxPixelSize: maxPixelSize) {
            self._loaded = State(initialValue: cached)
            self._fromCache = State(initialValue: true)
            self._revealed = State(initialValue: true)
        } else {
            self._loaded = State(initialValue: nil)
            self._fromCache = State(initialValue: false)
            self._revealed = State(initialValue: false)
        }
    }

    private var taskKey: String {
        "\(url?.absoluteString ?? "")#\(Int(maxPixelSize ?? 0))#\(retryNonce)"
    }

    public var body: some View {
        ZStack {
            if let img = loaded ?? url.flatMap({ RooftopImageCache.shared.image(for: $0, maxPixelSize: maxPixelSize) }) {
                content(Image(uiImage: img))
                    .opacity((fromCache || reduceMotion || revealed) ? 1 : 0)
                    .onAppear {
                        if !revealed && !fromCache && !reduceMotion {
                            withAnimation(.easeOut(duration: 0.18)) { revealed = true }
                        } else {
                            revealed = true
                        }
                    }
            } else if failed {
                Button {
                    failed = false
                    retryNonce += 1
                } label: {
                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                        .fill(palette.surfaceElevated)
                        .overlay(
                            Image(systemName: "arrow.clockwise")
                                .font(.icon(size: 16, weight: .semibold))
                                .foregroundColor(palette.textMuted)
                        )
                }
                .buttonStyle(.plain)
            } else {
                placeholder()
            }
        }
        .task(id: taskKey) {
            guard let url else {
                loaded = nil
                fromCache = false
                revealed = false
                failed = false
                return
            }
            if let cached = RooftopImageCache.shared.image(for: url, maxPixelSize: maxPixelSize) {
                fromCache = true
                revealed = true
                failed = false
                loaded = cached
                return
            }
            failed = false
            let targetPx = maxPixelSize
            do {
                let data: Data
                if shared {
                    guard let fetched = await AnimatedMediaLoader.shared.data(for: url) else {
                        if !Task.isCancelled { await MainActor.run { failed = true } }
                        return
                    }
                    data = fetched
                } else {
                    let (fetched, response) = try await URLSession.shared.data(from: url)
                    guard !Task.isCancelled else { return }
                    guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
                        await MainActor.run { failed = true }
                        return
                    }
                    data = fetched
                }
                guard !Task.isCancelled else { return }
                let uiImage: UIImage? = await Task.detached(priority: .userInitiated) {
                    if let targetPx {
                        return RooftopImageDecoder.downsample(data: data, maxPixelSize: targetPx)
                    }
                    return UIImage(data: data)
                }.value
                guard !Task.isCancelled else { return }
                guard let uiImage else {
                    await MainActor.run { failed = true }
                    return
                }
                RooftopImageCache.shared.insert(uiImage, for: url, maxPixelSize: targetPx)
                await MainActor.run {
                    fromCache = false
                    revealed = reduceMotion
                    failed = false
                    loaded = uiImage
                    if !reduceMotion {
                        withAnimation(.easeOut(duration: 0.18)) { revealed = true }
                    }
                }
            } catch {
                if !Task.isCancelled {
                    await MainActor.run { failed = true }
                }
            }
        }
    }
}

/// Computes an exact non-cropping display box for inline chat images/GIFs so placeholders reserve
/// the final height before decode completes (zero jump, zero aggressive crop).
public enum ChatMediaSizing {
    public static func fittedSize(
        width: Int?,
        height: Int?,
        maxWidth: CGFloat = 260,
        maxHeight: CGFloat = 280
    ) -> CGSize {
        let boundW = max(120, maxWidth)
        let boundH = max(120, maxHeight)
        guard let w = width, let h = height, w > 0, h > 0 else {
            return CGSize(width: min(boundW, 240), height: 160)
        }
        let natW = CGFloat(w)
        let natH = CGFloat(h)
        let scale = min(boundW / natW, boundH / natH, 1.0)
        let fitW = min(boundW, max(64, (natW * scale).rounded()))
        let fitH = min(boundH, max(44, (natH * scale).rounded()))
        return CGSize(width: fitW, height: fitH)
    }
}

/// Soft pulsing skeleton placeholder for inline chat media while downloading/decoding (replaces harsh spinners).
public struct MediaSkeletonPlaceholder: View {
    public let cornerRadius: CGFloat
    @Environment(\.rooftopPalette) private var palette
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var pulse = false

    public init(cornerRadius: CGFloat = 12) {
        self.cornerRadius = cornerRadius
    }

    public var body: some View {
        RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
            .fill(palette.surfaceElevated)
            .overlay(
                Image(systemName: "photo")
                    .font(.icon(size: 20, weight: .regular))
                    .foregroundColor(palette.textMuted.opacity(0.45))
            )
            .opacity(reduceMotion ? 0.78 : (pulse ? 0.56 : 0.94))
            .onAppear {
                guard !reduceMotion else { return }
                withAnimation(.easeInOut(duration: 0.9).repeatForever(autoreverses: true)) {
                    pulse = true
                }
            }
            .accessibilityHidden(true)
    }
}

/// A room's picture, beside its name: square, rounded. Nothing for a room without one.
/// On dark and OLED black themes, adds a deterministic neutral backing plate (`#666A73`) so both pure black
/// transparent icons (e.g. `#github`) and pure white transparent icons stay WCAG-legible without luminance heuristics.
public struct RoomPicture: View {
    @Environment(\.rooftopPalette) private var palette
    let fileID: String?
    let serverBase: String?
    var size: CGFloat = RooftopGlyph.channelIcon

    public var body: some View {
        if let fileID, let url = RooftopConfig.fileURL(fileID: fileID, serverBase: serverBase, isHome: false) {
            let radius: CGFloat = size <= 18 ? 4 : 6
            let pad: CGFloat = palette.isLight ? 0 : 1.5
            CachedAsyncImage(url: url, maxPixelSize: 128) { $0.resizable().scaledToFit() } placeholder: { Color.clear }
                .padding(pad)
                .frame(width: size, height: size)
                .background(palette.isLight ? Color.clear : Color(hex: 0x666A73)) // design-ok: neutral WCAG backing plate for dark/light icons on OLED
                .clipShape(RoundedRectangle(cornerRadius: radius, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: radius, style: .continuous)
                        .stroke(palette.isLight ? Color.clear : Color.white.opacity(0.14), lineWidth: 0.5)
                )
                .accessibilityHidden(true)
        }
    }
}

/// Native Apple AirPlay / AirPods / Bluetooth / Speaker output route button.
public struct NativeAudioRoutePicker: UIViewRepresentable {
    public var tintColor: UIColor = .label

    public init(tintColor: UIColor = .label) {
        self.tintColor = tintColor
    }

    public func makeUIView(context: Context) -> AVRoutePickerView {
        let picker = AVRoutePickerView()
        picker.tintColor = tintColor
        picker.activeTintColor = UIColor(red: 0.42, green: 0.36, blue: 1.0, alpha: 1.0)
        picker.prioritizesVideoDevices = false
        return picker
    }

    public func updateUIView(_ uiView: AVRoutePickerView, context: Context) {
        uiView.tintColor = tintColor
    }
}

// MARK: - Bundled Rooftop Brand, Avatar & Collector Assets

public enum RooftopAssets {
    public static let avatarPresetCount = 32
    private static let cache: NSCache<NSString, UIImage> = {
        let c = NSCache<NSString, UIImage>()
        c.countLimit = 96
        return c
    }()

    /// Load a bundled PNG or WebP asset synced by `tools/sync-assets.mjs` (cached in memory).
    public static func uiImage(named name: String) -> UIImage? {
        let key = name as NSString
        if let cached = cache.object(forKey: key) {
            return cached
        }
        for ext in ["png", "webp"] {
            if let url = Bundle.module.url(forResource: name, withExtension: ext),
               let img = UIImage(contentsOfFile: url.path) {
                cache.setObject(img, forKey: key)
                return img
            }
        }
        if let img = UIImage(named: name, in: Bundle.module, with: nil) {
            cache.setObject(img, forKey: key)
            return img
        }
        return nil
    }

    /// Deterministic default gaming portrait slot (`0..<32`), matching `src/app/avatar.ts` `avatarPresetSlotOf` 1:1.
    public static func avatarPresetSlot(for name: String) -> Int {
        let clean = name.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        var hash: UInt32 = 0
        for scalar in clean.unicodeScalars {
            hash = hash &* 73 &+ scalar.value
        }
        let mixed = (hash >> 5) ^ hash
        return Int(mixed % UInt32(avatarPresetCount))
    }

    /// Parse a built-in preset avatar token (`preset:0` .. `preset:31`).
    public static func presetAvatarIndex(from raw: String?) -> Int? {
        guard let raw else { return nil }
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.hasPrefix("preset:") else { return nil }
        let suffix = String(trimmed.dropFirst("preset:".count))
        guard !suffix.isEmpty, suffix.allSatisfy(\.isNumber), let idx = Int(suffix), (0..<avatarPresetCount).contains(idx) else {
            return nil
        }
        return idx
    }

    public static func avatarImage(slot: Int) -> UIImage? {
        guard (0..<avatarPresetCount).contains(slot) else { return nil }
        return uiImage(named: "avatar-\(slot)")
    }

    /// The same portrait as a file, for the viewer.
    static func avatarURL(slot: Int) -> URL? {
        ["png", "webp"].lazy.compactMap { Bundle.module.url(forResource: "avatar-\(slot)", withExtension: $0) }.first
    }

    public static func badgeImage(for badgeID: String) -> UIImage? {
        switch badgeID {
        case "early26": return uiImage(named: "badge-early26")
        case "o4b": return uiImage(named: "badge-o4b")
        case "werewolf": return uiImage(named: "badge-werewolf")
        default: return nil
        }
    }
}

/// Official Rooftop logomark rendered from the canonical `rooftop-logomark.png` synced by `tools/sync-assets.mjs`.
public struct RooftopLogoMark: View {
    public var size: CGFloat = 44

    public init(size: CGFloat = 44) {
        self.size = size
    }

    public var body: some View {
        let radius = size * (112.0 / 512.0)
        Group {
            if let img = RooftopAssets.uiImage(named: "rooftop-logomark") {
                Image(uiImage: img)
                    .resizable()
                    .interpolation(.high)
                    .scaledToFit()
            } else {
                RoundedRectangle(cornerRadius: radius, style: .continuous)
                    .fill(Color(hex: 0x6C5BFF))
            }
        }
        .frame(width: size, height: size)
        .clipShape(RoundedRectangle(cornerRadius: radius, style: .continuous))
    }
}

/// Official `ROOFTOP.GG` wordmark matching `rooftop-logo-light.svg` / `rooftop-logo-dark.svg`.
public struct RooftopWordmark: View {
    public var fontSize: CGFloat = 22
    @Environment(\.rooftopPalette) private var palette

    public init(fontSize: CGFloat = 22) {
        self.fontSize = fontSize
    }

    public var body: some View {
        HStack(spacing: 0) {
            Text("ROOFTOP")
                .foregroundColor(palette.textPrimary)
            Text(".GG")
                .foregroundColor(palette.isLight ? Color(hex: 0x5B48F0) : Color(hex: 0x9E92FF))
        }
        .font(.ui(size: fontSize, weight: .black))
        .tracking(1.4)
    }
}

// MARK: - Avatar with MSN Presence Status Dot

public enum RooftopAvatarKind: Sendable {
    case user
    case space
}

public struct RooftopAvatarView: View {
    public let name: String
    public let avatarID: String?
    public let serverBase: String?
    public let isHome: Bool
    public let colorHex: String?
    public let size: CGFloat
    public let status: String? // "online", "away", "busy", "offline", nil
    public let isOfficial: Bool
    public let kind: RooftopAvatarKind

    @Environment(\.rooftopPalette) private var palette

    public init(
        name: String,
        avatarID: String? = nil,
        serverBase: String? = nil,
        isHome: Bool = true,
        colorHex: String? = nil,
        size: CGFloat = 38,
        status: String? = nil,
        isOfficial: Bool = false,
        kind: RooftopAvatarKind = .user
    ) {
        self.name = name
        self.avatarID = avatarID
        self.serverBase = serverBase
        self.isHome = isHome
        self.colorHex = colorHex
        self.size = size
        self.status = status
        self.isOfficial = isOfficial
        self.kind = kind
    }

    private var initials: String {
        let clean = name.trimmingCharacters(in: .whitespacesAndNewlines)
        if clean.isEmpty { return "?" }
        let parts = clean.split(separator: " ")
        if parts.count >= 2, let a = parts[0].first, let b = parts[1].first {
            return String([a, b]).uppercased()
        }
        return String(clean.prefix(2)).uppercased()
    }

    private var fillColor: Color {
        Color(hexString: colorHex) ?? Color.rooftopAvatarColor(seed: name)
    }

    private var presetImage: UIImage? {
        if let idx = RooftopAssets.presetAvatarIndex(from: avatarID) {
            return RooftopAssets.avatarImage(slot: idx)
        }
        return nil
    }

    private var imageURL: URL? {
        guard let avatarID, !avatarID.isEmpty, RooftopAssets.presetAvatarIndex(from: avatarID) == nil else { return nil }
        return RooftopConfig.fileURL(fileID: avatarID, serverBase: serverBase, isHome: isHome)
    }

    public var body: some View {
        ZStack(alignment: .bottomTrailing) {
            Group {
                if isOfficial && imageURL == nil && presetImage == nil {
                    RooftopLogoMark(size: size)
                } else if let presetImg = presetImage {
                    Image(uiImage: presetImg)
                        .resizable()
                        .scaledToFill()
                } else if let url = imageURL {
                    CachedAsyncImage(url: url, maxPixelSize: RooftopImageDecoder.avatarMaxPixelSize) { image in
                        image.resizable().scaledToFill()
                    } placeholder: {
                        // Subtle tinted placeholder while custom photo loads (zero Flash-of-Wrong-Avatar).
                        Circle().fill(fillColor.opacity(0.28))
                    }
                } else if kind == .user, let defaultImg = RooftopAssets.avatarImage(slot: RooftopAssets.avatarPresetSlot(for: name)) {
                    Image(uiImage: defaultImg)
                        .resizable()
                        .scaledToFill()
                } else {
                    initialsCircle
                }
            }
            .frame(width: size, height: size)
            .clipShape(Circle())

            if let status {
                Circle()
                    .fill(statusColor(for: status))
                    .frame(width: max(10, size * 0.28), height: max(10, size * 0.28))
                    .overlay(Circle().stroke(palette.bg, lineWidth: 2))
                    .offset(x: 1, y: 1)
            }
        }
    }

    private var initialsCircle: some View {
        ZStack {
            Circle().fill(fillColor)
            Text(initials)
                .font(.ui(size: size * 0.38, weight: .bold))
                .foregroundColor(.white)
        }
    }

    private func statusColor(for s: String) -> Color {
        switch s {
        case "online": return palette.success
        case "away": return palette.warning
        case "busy": return palette.danger
        default: return palette.textMuted.opacity(0.6)
        }
    }
}

// MARK: - Verified & Real Pixel-Art Collector Badges

public struct MemberBadgesRow: View {
    public let rooftopTeam: Bool
    public let official: Bool
    public let bot: Bool
    public let early26: Bool
    public let o4b: Bool
    public let werewolf: Bool

    @Environment(\.rooftopPalette) private var palette

    public init(rooftopTeam: Bool = false, official: Bool = false, bot: Bool = false, early26: Bool = false, o4b: Bool = false, werewolf: Bool = false) {
        self.rooftopTeam = rooftopTeam
        self.official = official
        self.bot = bot
        self.early26 = early26
        self.o4b = o4b
        self.werewolf = werewolf
    }

    public var body: some View {
        HStack(spacing: 4) {
            if official {
                verifiedPill(label: "Official", tint: palette.success)
            }
            if rooftopTeam {
                verifiedIconBadge(tint: palette.accent, accessibilityLabel: "Verified Rooftop Team")
            }
            if bot {
                Text("BOT")
                    .font(.ui(size: 9, weight: .bold))
                    .padding(.horizontal, 4)
                    .padding(.vertical, 1)
                    .background(palette.accentSoft)
                    .foregroundColor(palette.accent)
                    .clipShape(RoundedRectangle(cornerRadius: 4, style: .continuous))
            }
            if early26 {
                collectorBadgeIcon("early26", fallback: "sparkles", color: Color(hex: 0xF59E0B))
            }
            if o4b {
                collectorBadgeIcon("o4b", fallback: "flame.fill", color: Color(hex: 0xEF4444))
            }
            if werewolf {
                collectorBadgeIcon("werewolf", fallback: "moon.stars.fill", color: Color(hex: 0xA855F7))
            }
        }
    }

    private func verifiedIconBadge(tint: Color, accessibilityLabel: String) -> some View {
        Image(systemName: "checkmark.shield.fill")
            .font(.icon(size: 11, weight: .bold))
            .frame(width: 17, height: 17)
            .background(tint.opacity(0.16), in: RoundedRectangle(cornerRadius: 5, style: .continuous))
            .foregroundColor(tint)
            .accessibilityLabel(accessibilityLabel)
    }

    private func verifiedPill(label: String, tint: Color) -> some View {
        HStack(spacing: 2) {
            Image(systemName: "checkmark.shield.fill")
                .font(.icon(size: 9, weight: .bold))
            Text(label)
                .font(.ui(size: 9, weight: .bold))
        }
        .padding(.horizontal, 5)
        .padding(.vertical, 2)
        .background(tint.opacity(0.16), in: Capsule())
        .foregroundColor(tint)
    }

    @ViewBuilder
    private func collectorBadgeIcon(_ id: String, fallback: String, color: Color) -> some View {
        if let uiImg = RooftopAssets.badgeImage(for: id) {
            Image(uiImage: uiImg)
                .interpolation(.none)
                .resizable()
                .scaledToFit()
                .frame(width: 16, height: 16)
        } else {
            Image(systemName: fallback)
                .font(.icon(size: 11))
                .foregroundColor(color)
        }
    }
}

// MARK: - Native GIF Picker Sheet

public struct GifPickerSheet: View {
    @EnvironmentObject private var app: AppModel
    @Environment(\.rooftopPalette) private var palette
    @Environment(\.dismiss) private var dismiss

    public let onPick: (GifItem) -> Void
    @State private var query = ""
    @State private var gifs: [GifItem] = []
    @State private var loading = false

    public init(onPick: @escaping (GifItem) -> Void) {
        self.onPick = onPick
    }

    public var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                HStack {
                    Image(systemName: "magnifyingglass").foregroundColor(palette.textMuted)
                    TextField(app.l10n.t("Rechercher un GIF…", "Search GIFs…"), text: $query)
                        .textInputAutocapitalization(.never)
                        .submitLabel(.search)
                        .onSubmit { Task { await runSearch() } }
                }
                .padding(10)
                .background(palette.surfaceElevated, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                .padding()

                if loading {
                    ProgressView().padding(.top, 40)
                    Spacer()
                } else if gifs.isEmpty {
                    Text(app.l10n.t("Aucun GIF trouvé.", "No GIFs found."))
                        .foregroundColor(palette.textMuted)
                        .padding(.top, 40)
                    Spacer()
                } else {
                    ScrollView {
                        LazyVGrid(columns: [GridItem(.flexible(), spacing: 8), GridItem(.flexible(), spacing: 8)], spacing: 8) {
                            ForEach(gifs) { gif in
                                Button {
                                    onPick(gif)
                                    query = ""
                                    dismiss()
                                } label: {
                                    AnimatedRemoteImageView(
                                        url: URL(string: gif.preview),
                                        contentMode: .scaleAspectFill,
                                        maxPixelSize: AnimatedImageDecoder.pickerGifMaxPixelSize,
                                        targetPointSize: CGSize(width: 180, height: 120)
                                    )
                                        .frame(height: 120)
                                        .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                                }
                            }
                        }
                        .padding(.horizontal)
                        .padding(.bottom, 24)
                    }
                }
            }
            .background(palette.bg)
            .navigationTitle("GIF")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(app.l10n.cancel) { dismiss() }
                }
            }
            .task(id: query) {
                if !query.isEmpty {
                    try? await Task.sleep(nanoseconds: 250_000_000)
                    guard !Task.isCancelled else { return }
                }
                await runSearch()
            }
        }
    }

    private func runSearch() async {
        loading = true
        gifs = await app.api.searchGifs(query: query)
        loading = false
    }
}
