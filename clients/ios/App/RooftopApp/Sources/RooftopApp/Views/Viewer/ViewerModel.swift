import AVFoundation
import Photos
import SwiftUI
import UIKit

/// The viewer while it is open: the file shown, its video, and what is done with it.
@MainActor
final class ViewerModel: ObservableObject {
    /// `noLook`: there, but nothing can draw it: it is still saved and shared.
    enum Trouble: String { case missing, noLook, tooLong, noPlay }
    enum Act: String { case copy, save, share }

    let album: ViewerAlbum
    let files: ViewerFiles
    @Published private(set) var index: Int
    @Published var bars = true
    /// Pulled by a finger: nothing lies over it meanwhile.
    @Published var pulled = false
    @Published private(set) var trouble: [String: Trouble] = [:]
    @Published private(set) var tries = 0
    @Published private(set) var busy: Act?
    @Published private(set) var told: String?
    @Published var page = (now: 1, all: 0)
    @Published var showRawMarkdown = false

    let player = AVPlayer()
    @Published private(set) var playing = false
    @Published private(set) var time: Double = 0
    @Published private(set) var length: Double = 0
    @Published private(set) var muted = false
    @Published private(set) var speed: Float = 1

    private let inCall: () -> Bool
    private let report: (String) -> Void
    private var left: [String: Double] = [:]
    private var opened: String?
    private var clock: Any?
    private var watches: [NSObjectProtocol] = []
    private var ready: NSKeyValueObservation?
    private var telling: Task<Void, Never>?
    private var work: Task<Void, Never>?
    private let exporter = FileExporter()

    var file: ViewerFile { album.files[index] }

    init(album: ViewerAlbum, files: ViewerFiles, inCall: @escaping () -> Bool, report: @escaping (String) -> Void) {
        self.album = album
        self.files = files
        self.inCall = inCall
        self.report = report
        index = album.start
    }

    func go(to next: Int) {
        guard next != index, album.files.indices.contains(next) else { return }
        stopVideo()
        index = next
        showRawMarkdown = false
        openVideo()
    }

    /// Told with its kind alone: neither its name, nor where it is, nor what it says.
    func fail(_ one: ViewerFile, _ why: Trouble, _ error: Error? = nil) {
        guard trouble[one.id] == nil else { return }
        trouble[one.id] = why
        // Too long, or of a kind no phone draws: said to the person, and nothing is broken.
        if let error, RooftopErrorScrubber.isTransientNetwork(error) { return }
        if why != .tooLong, one.kind != .other || why == .missing { report("show \(one.kind): \(why.rawValue)") }
    }
    func again() {
        trouble[file.id] = nil
        tries += 1
        openVideo()
    }

    func tell(_ words: String) {
        told = words
        UIAccessibility.post(notification: .announcement, argument: words)
        telling?.cancel()
        telling = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 1_800_000_000)
            if !Task.isCancelled { self?.told = nil }
        }
    }

    // MARK: The video

    func openVideo() {
        let one = file
        guard one.kind == .video, opened != one.id else { return }
        opened = one.id
        Task { @MainActor in
            // In the clear, it plays as it comes; an encrypted one is whole first.
            var from = one.url
            if one.encrypted {
                do { from = try await files.file(one) } catch { return fail(one, .missing, error) }
            }
            guard opened == one.id, let from else { return }
            if !inCall() {
                // Heard even with the phone on silent, as a video one opens is. A call keeps its own sound.
                try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .moviePlayback)
                try? AVAudioSession.sharedInstance().setActive(true)
            }
            let item = AVPlayerItem(url: from)
            ready = item.observe(\.status) { [weak self] item, _ in
                let status = item.status, length = item.duration.seconds
                Task { @MainActor in
                    guard let self, self.opened == one.id else { return }
                    if status == .failed { self.fail(one, .noPlay); self.playing = false }
                    if status == .readyToPlay, length.isFinite { self.length = length }
                }
            }
            player.replaceCurrentItem(with: item)
            player.isMuted = muted
            if let at = left[one.id] { await player.seek(to: CMTime(seconds: at, preferredTimescale: 600)) }
            guard opened == one.id else { return }
            watch(item)
            play()
        }
    }

    private func watch(_ item: AVPlayerItem) {
        clock = clock ?? player.addPeriodicTimeObserver(forInterval: CMTime(seconds: 0.25, preferredTimescale: 600), queue: .main) { [weak self] at in
            let seconds = at.seconds
            MainActor.assumeIsolated { self?.time = seconds.isFinite ? seconds : 0 }
        }
        watches.forEach(NotificationCenter.default.removeObserver)
        watches = [NotificationCenter.default.addObserver(forName: .AVPlayerItemDidPlayToEndTime, object: item, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.playing = false; self?.bars = true }
        }]
    }

    private func play() {
        if length > 0, time >= length - 0.1 { player.seek(to: .zero) }
        player.playImmediately(atRate: speed)
        playing = true
    }
    func playOrPause() {
        guard player.currentItem != nil else { return }
        if playing { player.pause(); playing = false } else { play() }
    }
    func seek(_ at: Double) {
        time = at
        player.seek(to: CMTime(seconds: at, preferredTimescale: 600), toleranceBefore: .zero, toleranceAfter: .zero)
    }
    func set(speed new: Float) {
        speed = new
        if playing { player.rate = new }
    }
    func turnSound() { muted.toggle(); player.isMuted = muted }

    private func stopVideo() {
        guard let one = opened else { return }
        if time > 0, time < length - 0.5 { left[one] = time } else { left[one] = nil }
        opened = nil
        ready = nil
        player.pause()
        player.replaceCurrentItem(with: nil)
        (playing, time, length) = (false, 0, 0)
    }

    // MARK: Copy, save, share

    func act(_ act: Act, saved: String, copied: String, failed: String) {
        guard busy == nil else { return }
        busy = act
        let one = file
        work = Task {
            defer { busy = nil }
            let url: URL
            do { url = try await files.file(one) } catch {
                if !RooftopErrorScrubber.isTransientNetwork(error) { report("\(act.rawValue) \(one.kind): missing") }
                return tell(failed)
            }
            switch act {
            case .copy:
                let done = await Self.copy(one, url)
                if !done { report("copy \(one.kind): failed") }
                tell(done ? copied : failed)
            case .share: share(url)
            case .save: if await Self.keepInPhotos(one, url) { tell(saved) } else { exporter.export(url) { self.tell(saved) } }
            }
        }
    }

    private static func copy(_ one: ViewerFile, _ url: URL) async -> Bool {
        if one.kind == .text {
            guard let words = try? ViewerFiles.words(of: url) else { return false }
            UIPasteboard.general.string = words
            return true
        }
        guard let item = await Task.detached(operation: { pasted(url) }).value else { return false }
        UIPasteboard.general.setItems([item])
        return true
    }

    /// The picture as it is, and as a PNG for the apps that do not read its own kind.
    nonisolated static func pasted(_ url: URL) -> [String: Data]? {
        guard let data = try? Data(contentsOf: url), let source = CGImageSourceCreateWithData(data as CFData, nil), let kind = CGImageSourceGetType(source) as String? else { return nil }
        var item = [kind: data]
        if !["public.png", "public.jpeg", "com.compuserve.gif"].contains(kind), let png = UIImage(data: data)?.pngData() { item["public.png"] = png }
        return item
    }

    /// In Photos, as the file is: a GIF still moves there. False: Photos does not take it, or was refused.
    private static func keepInPhotos(_ one: ViewerFile, _ url: URL) async -> Bool {
        guard one.kind.inAlbum else { return false }
        let allowed = await PHPhotoLibrary.requestAuthorization(for: .addOnly)
        guard allowed == .authorized || allowed == .limited else { return false }
        let kind: PHAssetResourceType = one.kind == .image ? .photo : .video
        return (try? await PHPhotoLibrary.shared().performChanges { PHAssetCreationRequest.forAsset().addResource(with: kind, fileURL: url, options: nil) }) != nil
    }

    private func share(_ url: URL) {
        player.pause()
        playing = false
        let sheet = UIActivityViewController(activityItems: [url], applicationActivities: nil)
        guard let top = UIViewController.onTop else { return }
        // On an iPad the sheet needs a place to come from: the button, at the bottom right.
        sheet.popoverPresentationController?.sourceView = top.view
        sheet.popoverPresentationController?.sourceRect = CGRect(x: top.view.bounds.width * 0.8, y: top.view.bounds.height - 90, width: 1, height: 1)
        top.present(sheet, animated: true)
    }

    /// The files leave with the viewer, once what is being saved is saved.
    func leave() {
        stopVideo()
        if let clock { player.removeTimeObserver(clock) }
        clock = nil
        watches.forEach(NotificationCenter.default.removeObserver)
        watches = []
        if album.files.contains(where: { $0.kind == .video }), !inCall() {
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
            CallKitManager.configureAmbientAudioOnLaunch()
        }
        Task { [files, work] in
            await work?.value
            files.clear()
        }
    }
}

/// « Save to Files », the system's own.
@MainActor
private final class FileExporter: NSObject, UIDocumentPickerDelegate {
    private var done: (() -> Void)?

    func export(_ url: URL, done: @escaping () -> Void) {
        self.done = done
        let picker = UIDocumentPickerViewController(forExporting: [url], asCopy: true)
        picker.delegate = self
        UIViewController.onTop?.present(picker, animated: true)
    }
    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) { done?(); done = nil }
    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) { done = nil }
}

extension UIViewController {
    @MainActor static var onTop: UIViewController? {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        var top = (scenes.first { $0.activationState == .foregroundActive } ?? scenes.first)?.windows.first { $0.isKeyWindow }?.rootViewController
        while let over = top?.presentedViewController, !over.isBeingDismissed { top = over }
        return top
    }
}
