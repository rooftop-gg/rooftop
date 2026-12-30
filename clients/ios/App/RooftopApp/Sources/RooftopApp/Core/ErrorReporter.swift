import Foundation
import MetricKit
import UIKit

/// Client-side secret/PII scrubber and transient-network filter for `POST /api/report` -> Zenhook `#errors`.
/// Mirrors `src/runtime/error-filter.ts` so real iOS crashes, E2EE, Voice, Push, and protocol faults reach
/// `#errors` with zero tokens, emails, recovery keys, or subway/airplane-mode noise.
public enum RooftopErrorScrubber {
    private static let safeWhereCharset = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_.-")

    private static let transientURLErrorCodes: Set<Int> = [
        NSURLErrorCancelled,                // -999
        NSURLErrorTimedOut,                 // -1001
        NSURLErrorCannotFindHost,           // -1003
        NSURLErrorCannotConnectToHost,      // -1004
        NSURLErrorNetworkConnectionLost,    // -1005
        NSURLErrorDNSLookupFailed,          // -1006
        NSURLErrorNotConnectedToInternet,   // -1009
        NSURLErrorInternationalRoamingOff,  // -1018
        NSURLErrorCallIsActive,             // -1019
        NSURLErrorDataNotAllowed,           // -1020
    ]

    private static let transientPOSIXCodes: Set<Int> = [
        50, // ENETDOWN
        51, // ENETUNREACH
        53, // ECONNABORTED
        54, // ECONNRESET
        57, // ENOTCONN
        60, // ETIMEDOUT
        61, // ECONNREFUSED
        64, // EHOSTDOWN
        65, // EHOSTUNREACH
    ]

    /// Normalizes a `where` tag to satisfy server `SAFE_WHERE_RE` (`^[a-z0-9_.-]{1,40}$`).
    public static func sanitizeWhereTag(_ raw: String) -> String {
        let filtered = String(raw.unicodeScalars.filter { safeWhereCharset.contains($0) })
        let trimmed = String(filtered.prefix(40))
        return trimmed.isEmpty ? "ios_unknown" : trimmed
    }

    /// Removes control chars, URL query/fragment secrets, Bearer tokens, JWTs, emails,
    /// E2EE recovery keys, and local filesystem paths.
    public static func scrub(_ raw: String, maxLength: Int = 320) -> String {
        var text = raw
        // Collapse ASCII control characters / newlines to spaces.
        text = text.replacingOccurrences(of: #"[\x00-\x1F\x7F]+"#, with: " ", options: .regularExpression)
        // Strip URL query strings and fragments (invite secrets, tokens).
        text = text.replacingOccurrences(
            of: #"((?:https?|wss?|rooftop):\/\/[^\s?#)'"`]+)[?#][^\s)'"`]*"#,
            with: "$1",
            options: [.regularExpression, .caseInsensitive]
        )
        // Redact Bearer tokens.
        text = text.replacingOccurrences(
            of: #"\bBearer\s+[A-Za-z0-9._~+/=-]{8,}"#,
            with: "Bearer [redacted]",
            options: [.regularExpression, .caseInsensitive]
        )
        // Redact JWTs.
        text = text.replacingOccurrences(
            of: #"\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b"#,
            with: "[redacted]",
            options: .regularExpression
        )
        // Redact 55-char Base32 E2EE recovery keys (`XXXXX-XXXXX-...`).
        text = text.replacingOccurrences(
            of: #"\b[A-Z2-7]{5}(?:-[A-Z2-7]{5}){5,}\b"#,
            with: "[recovery-key]",
            options: [.regularExpression, .caseInsensitive]
        )
        // Redact email addresses.
        text = text.replacingOccurrences(
            of: #"\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b"#,
            with: "[email]",
            options: [.regularExpression, .caseInsensitive]
        )
        // Redact local user/container paths.
        text = text.replacingOccurrences(
            of: #"(/var/mobile/Containers/[^\s]+|/private/var/mobile/[^\s]+|/Users/[^/\s]+|/home/[^/\s]+)"#,
            with: "~",
            options: .regularExpression
        )
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.count > maxLength {
            return String(trimmed.prefix(maxLength))
        }
        return trimmed
    }

    public static func isTransientNetwork(_ error: Error) -> Bool {
        if let apiErr = error as? RooftopAPIError {
            switch apiErr {
            case .authChanged, .signInCancelled, .unauthorized:
                return true
            case .http(let code, _):
                // Expected client-side validation / auth / rate-limit statuses are not server/app faults.
                return code == 400 || code == 401 || code == 403 || code == 404 || code == 409 || code == 429
            default:
                break
            }
        }
        let ns = error as NSError
        if ns.domain == NSURLErrorDomain && transientURLErrorCodes.contains(ns.code) {
            return true
        }
        if ns.domain == NSPOSIXErrorDomain && transientPOSIXCodes.contains(ns.code) {
            return true
        }
        // iOS Simulator APNs unsupported error (3010).
        if ns.domain == NSCocoaErrorDomain && ns.code == 3010 {
            return true
        }
        if let underlying = ns.userInfo[NSUnderlyingErrorKey] as? Error, isTransientNetwork(underlying) {
            return true
        }
        return isTransientNetworkMessage(ns.localizedDescription)
    }

    public static func isTransientNetworkMessage(_ message: String) -> Bool {
        let lower = message.lowercased()
        let transientFragments = [
            "internet connection appears to be offline",
            "network connection was lost",
            "request timed out",
            "could not connect to the server",
            "a server with the specified hostname could not be found",
            "data connection is not currently allowed",
            "remote notifications are not supported in the simulator",
            "nsurlerrordomain code=-1009",
            "nsurlerrordomain code=-1005",
            "nsurlerrordomain code=-1001",
            "nsurlerrordomain code=-999",
            "cancelled",
        ]
        return transientFragments.contains { lower.contains($0) }
    }

    /// `state`, what was going on, comes after the error: a report is told from the others by how it begins.
    public static func describeError(_ error: Error, context: String? = nil, state: String? = nil) -> String {
        let ns = error as NSError
        let base: String
        if let apiErr = error as? RooftopAPIError {
            base = apiErr.localizedDescription
        } else {
            base = "\(ns.domain)(\(ns.code)): \(ns.localizedDescription)"
        }
        let told = [context, base, state].compactMap { $0 }.filter { !$0.isEmpty }
        return scrub(told.joined(separator: " | "))
    }
}

/// Captures native iOS crashes (`NSSetUncaughtExceptionHandler` + Apple `MetricKit` crash/hang/CPU/disk diagnostics)
/// and forwards scrubbed summaries through Rooftop's `POST /api/report` -> Zenhook `#errors` pipeline.
public final class IosDiagnosticsReporter: NSObject, MXMetricManagerSubscriber, @unchecked Sendable {
    public static let shared = IosDiagnosticsReporter()

    private static let pendingCrashKey = "rooftop.ios.pendingCrash.v1"
    private static let pendingFoomKey = "rooftop.ios.pendingFoom.v1"
    private static let inForegroundKey = "rooftop.ios.inForeground.v1"
    private static let foregroundContextKey = "rooftop.ios.foregroundContext.v1"
    private static let lastExceptionAtKey = "rooftop.ios.lastExceptionAt.v1"
    private static let lastExceptionVersionKey = "rooftop.ios.lastExceptionVer.v1"
    private static let seenMetricKitCrashesKey = "rooftop.ios.seenMkCrashes.v1"
    private static var previousExceptionHandler: (@convention(c) (NSException) -> Void)?

    private let lock = NSLock()
    private var started = false
    private var onReport: ((String, String) -> Void)?
    private var lifecycleObservers: [NSObjectProtocol] = []

    private var hasHostAppBundle: Bool {
        Bundle.main.bundleURL.pathExtension == "app"
    }

    private override init() {
        super.init()
    }

    public func start(
        defaults: UserDefaults = .standard,
        onReport: @escaping (String, String) -> Void,
        deliverReliably: (@Sendable (String, String) async -> Bool)? = nil
    ) {
        lock.lock()
        self.onReport = onReport
        let alreadyStarted = started
        started = true
        lock.unlock()

        promotePreviousForegroundTermination(defaults: defaults)
        if let deliverReliably {
            Task.detached(priority: .utility) {
                await self.flushPendingCrashReliably(defaults: defaults, deliver: deliverReliably)
            }
        } else {
            flushPendingCrash(defaults: defaults, onReport: onReport)
        }

        guard !alreadyStarted, hasHostAppBundle else { return }
        MXMetricManager.shared.add(self)
        Self.installUncaughtExceptionHandler()
        installLifecycleObservers(defaults: defaults)
    }

    private func installLifecycleObservers(defaults: UserDefaults) {
        let center = NotificationCenter.default
        let bg = center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { _ in
            Self.markEnteredBackground(defaults: defaults)
        }
        let term = center.addObserver(forName: UIApplication.willTerminateNotification, object: nil, queue: .main) { _ in
            Self.markEnteredBackground(defaults: defaults)
        }
        lock.lock()
        lifecycleObservers = [bg, term]
        lock.unlock()
    }

    /// Record that the app is actively in the foreground so a silent OOM/watchdog kill (FOOM)
    /// is detected on next launch without false positives from normal iOS background evictions.
    public static func markForegroundActive(
        view: String,
        inCall: Bool,
        version: String,
        defaults: UserDefaults = .standard
    ) {
        let ctx = RooftopErrorScrubber.scrub("v=\(version) view=\(view) in_call=\(inCall)")
        defaults.set(true, forKey: inForegroundKey)
        defaults.set(ctx, forKey: foregroundContextKey)
    }

    /// Clear the foreground flag on clean background transition or termination.
    public static func markEnteredBackground(defaults: UserDefaults = .standard) {
        defaults.set(false, forKey: inForegroundKey)
    }

    /// Promote an unclean foreground termination (FOOM / watchdog) into a pending crash report
    /// unless a more specific `NSException` breadcrumb is already waiting.
    public func promotePreviousForegroundTermination(defaults: UserDefaults = .standard) {
        let wasForeground = defaults.bool(forKey: Self.inForegroundKey)
        defaults.set(false, forKey: Self.inForegroundKey)
        guard wasForeground else { return }
        if let existing = defaults.string(forKey: Self.pendingCrashKey), !existing.isEmpty {
            return
        }
        let ctx = defaults.string(forKey: Self.foregroundContextKey) ?? "v=?"
        let scrubbed = RooftopErrorScrubber.scrub("foreground termination without clean exit | \(ctx)")
        if scrubbed.count >= 4 {
            defaults.set(scrubbed, forKey: Self.pendingFoomKey)
        }
    }

    /// Records that an uncaught `NSException` breadcrumb was delivered so Apple MetricKit does not
    /// double-count the same SIGABRT crash as a second `ios_crash`.
    static func markExceptionDelivered(version: String? = nil, at: TimeInterval = Date().timeIntervalSince1970, defaults: UserDefaults = .standard) {
        let ver = version ?? (Bundle.main.infoDictionary?["CFBundleVersion"] as? String) ?? ""
        defaults.set(at, forKey: lastExceptionAtKey)
        defaults.set(ver, forKey: lastExceptionVersionKey)
    }

    /// Deduplicates re-delivered MetricKit crash payloads and suppresses SIGABRT MetricKit crashes
    /// that duplicate an already-delivered `ios_exception` breadcrumb for the same build & window.
    static func shouldSkipMetricKitCrash(
        version: String,
        excType: String,
        sig: String,
        at: String,
        windowBegin: TimeInterval,
        windowEnd: TimeInterval,
        defaults: UserDefaults = .standard
    ) -> Bool {
        let fingerprint = "\(version)|\(excType)|\(sig)|\(at)|\(Int(windowBegin))"
        var seen = defaults.stringArray(forKey: seenMetricKitCrashesKey) ?? []
        if seen.contains(fingerprint) {
            return true
        }
        let lastExcAt = defaults.double(forKey: lastExceptionAtKey)
        let lastExcVer = defaults.string(forKey: lastExceptionVersionKey) ?? ""
        let matchesDeliveredException = sig == "sig=6"
            && lastExcAt > 0
            && (lastExcVer.isEmpty || lastExcVer == version)
            && lastExcAt >= windowBegin - 120
            && lastExcAt <= windowEnd + 86_400
        seen.append(fingerprint)
        if seen.count > 32 {
            seen.removeFirst(seen.count - 32)
        }
        defaults.set(seen, forKey: seenMetricKitCrashesKey)
        return matchesDeliveredException
    }

    /// Reads and clears any crash breadcrumb written by the uncaught exception handler on the previous launch.
    public func flushPendingCrash(defaults: UserDefaults = .standard, onReport: (String, String) -> Void) {
        if let raw = defaults.string(forKey: Self.pendingCrashKey), !raw.isEmpty {
            defaults.removeObject(forKey: Self.pendingCrashKey)
            let cleaned = RooftopErrorScrubber.scrub(raw)
            if cleaned.count >= 4 {
                Self.markExceptionDelivered(defaults: defaults)
                onReport("ios_exception", cleaned)
            }
        }
        if let foom = defaults.string(forKey: Self.pendingFoomKey), !foom.isEmpty {
            defaults.removeObject(forKey: Self.pendingFoomKey)
            let cleaned = RooftopErrorScrubber.scrub(foom)
            if cleaned.count >= 4 {
                onReport("ios_foom", cleaned)
            }
        }
    }

    /// Reliable offline-safe flush: keeps persisted crash/FOOM breadcrumbs in `UserDefaults`
    /// until `deliver` confirms HTTP 2xx, removing invalid payloads immediately so they never loop.
    @discardableResult
    public func flushPendingCrashReliably(
        defaults: UserDefaults = .standard,
        deliver: @Sendable (String, String) async -> Bool
    ) async -> Bool {
        var anyDelivered = false
        for (key, whereTag) in [(Self.pendingCrashKey, "ios_exception"), (Self.pendingFoomKey, "ios_foom")] {
            guard let raw = defaults.string(forKey: key), !raw.isEmpty else { continue }
            let cleaned = RooftopErrorScrubber.scrub(raw)
            if cleaned.count < 4 {
                defaults.removeObject(forKey: key)
                continue
            }
            if await deliver(whereTag, cleaned) {
                defaults.removeObject(forKey: key)
                if whereTag == "ios_exception" {
                    Self.markExceptionDelivered(defaults: defaults)
                }
                anyDelivered = true
            }
        }
        return anyDelivered
    }

    /// Exposed for deterministic unit testing of crash persistence + flush without crashing the test runner.
    public static func recordCrashBreadcrumb(name: String, reason: String?, topFrame: String?, defaults: UserDefaults = .standard) {
        let parts = [
            "exc=\(name)",
            reason.map { "reason=\($0)" },
            topFrame.map { "frame=\($0)" },
        ].compactMap { $0 }
        let scrubbed = RooftopErrorScrubber.scrub(parts.joined(separator: " | "))
        defaults.set(scrubbed, forKey: pendingCrashKey)
    }

    private static func installUncaughtExceptionHandler() {
        previousExceptionHandler = NSGetUncaughtExceptionHandler()
        NSSetUncaughtExceptionHandler { exception in
            let frame = exception.callStackSymbols.first(where: { $0.contains("Rooftop") }) ?? exception.callStackSymbols.first
            IosDiagnosticsReporter.recordCrashBreadcrumb(
                name: exception.name.rawValue,
                reason: exception.reason,
                topFrame: frame
            )
            IosDiagnosticsReporter.previousExceptionHandler?(exception)
        }
    }

    /// Where the thread that crashed was: its two first frames, then ours, as "binary+offset" (read with the build's symbols).
    static func crashedFrames(_ tree: Data) -> String {
        struct Frame: Decodable {
            let binaryName: String?
            let offsetIntoBinaryTextSegment: Int?
            let subFrames: [Frame]?
        }
        struct Stack: Decodable { let threadAttributed: Bool?; let callStackRootFrames: [Frame]? }
        struct Tree: Decodable { let callStacks: [Stack] }
        guard let stacks = try? JSONDecoder().decode(Tree.self, from: tree).callStacks,
              let crashed = stacks.first(where: { $0.threadAttributed == true }) ?? stacks.first else { return "?" }
        var frames: [Frame] = []
        var next = crashed.callStackRootFrames?.first
        while let frame = next, frames.count < 200 {
            frames.append(frame)
            next = frame.subFrames?.first
        }
        let ours = frames.dropFirst(2).filter { $0.binaryName?.hasPrefix("Rooftop") == true || $0.binaryName == "App" }
        let said = (frames.prefix(2) + ours.prefix(5)).map { "\($0.binaryName ?? "?")+\($0.offsetIntoBinaryTextSegment ?? 0)" }
        return said.isEmpty ? "?" : said.joined(separator: ",")
    }

    public func didReceive(_ payloads: [MXDiagnosticPayload]) {
        lock.lock()
        let sink = onReport
        lock.unlock()
        guard let sink else { return }

        for payload in payloads {
            if let crashes = payload.crashDiagnostics {
                for crash in crashes.prefix(3) {
                    let meta = crash.metaData
                    let excType = crash.exceptionType.map { "exc=\($0)" } ?? "exc=?"
                    let sig = crash.signal.map { "sig=\($0)" } ?? "sig=?"
                    let term = crash.terminationReason ?? "crash"
                    // What locates it comes first: the server keeps the beginning of a long report.
                    let at = Self.crashedFrames(crash.callStackTree.jsonRepresentation())
                    if Self.shouldSkipMetricKitCrash(
                        version: crash.applicationVersion,
                        excType: excType,
                        sig: sig,
                        at: at,
                        windowBegin: payload.timeStampBegin.timeIntervalSince1970,
                        windowEnd: payload.timeStampEnd.timeIntervalSince1970
                    ) {
                        continue
                    }
                    let msg = RooftopErrorScrubber.scrub(
                        "v=\(crash.applicationVersion) \(excType) \(sig) at=\(at) os=\(meta.osVersion) dev=\(meta.deviceType) \(term)"
                    )
                    sink("ios_crash", msg)
                }
            }
            if let hangs = payload.hangDiagnostics {
                for hang in hangs.prefix(2) {
                    let meta = hang.metaData
                    let durMs = Int(hang.hangDuration.converted(to: .milliseconds).value.rounded())
                    let msg = RooftopErrorScrubber.scrub(
                        "hang=\(durMs)ms os=\(meta.osVersion) dev=\(meta.deviceType)"
                    )
                    sink("ios_hang", msg)
                }
            }
            if let cpuExcs = payload.cpuExceptionDiagnostics {
                for cpu in cpuExcs.prefix(2) {
                    let meta = cpu.metaData
                    let cpuSec = Int(cpu.totalCPUTime.converted(to: .seconds).value.rounded())
                    let msg = RooftopErrorScrubber.scrub(
                        "cpu_exc=\(cpuSec)s os=\(meta.osVersion) dev=\(meta.deviceType)"
                    )
                    sink("ios_cpu_exc", msg)
                }
            }
            if let diskExcs = payload.diskWriteExceptionDiagnostics {
                for disk in diskExcs.prefix(2) {
                    let meta = disk.metaData
                    let mb = Int(disk.totalWritesCaused.converted(to: .megabytes).value.rounded())
                    let msg = RooftopErrorScrubber.scrub(
                        "disk_exc=\(mb)MB os=\(meta.osVersion) dev=\(meta.deviceType)"
                    )
                    sink("ios_disk_exc", msg)
                }
            }
        }
    }
}
