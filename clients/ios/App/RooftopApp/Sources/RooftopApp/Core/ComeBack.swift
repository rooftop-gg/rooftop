import Foundation
import Network
import os

/// How long before trying a server that went away again: the same pace in every app (`src/runtime/comeback.ts`).
/// It is nearly always an update, over in seconds: asked each second at first, so that the people of a call come back
/// together (after a crash, those already back speak with new keys that the others do not have yet), then at leisure
/// and never everyone at the same instant.
enum ComeBack {
    static func milliseconds(tries: Int, chance: Double = .random(in: 0..<1)) -> UInt64 {
        if tries < 30 { return UInt64(950 + chance * 100) }
        return UInt64((tries < 45 ? 4000 : 15_000) * (0.75 + chance / 2))
    }

    private static let calls = OSAllocatedUnfairLock(initialState: 0)

    /// The network or the app is back: nobody waits any longer.
    static func now() { calls.withLock { $0 += 1 } }

    static func pause(tries: Int) async {
        let before = calls.withLock { $0 }
        var left = milliseconds(tries: tries)
        while left > 0, !Task.isCancelled, calls.withLock({ $0 }) == before {
            let slice = min(left, 250)
            try? await Task.sleep(nanoseconds: slice * 1_000_000)
            left -= slice
        }
    }
}

/// Cancellable reconnect backoff waiter that wakes immediately when network connectivity returns or the app foregrounds.
final class ReconnectWaiter: @unchecked Sendable {
    private let lock = NSLock()
    private var continuation: CheckedContinuation<Bool, Never>?
    private var timerTask: Task<Void, Never>?

    /// Sleeps for the ComeBack duration. Returns `true` if woken early by `wake()` (so caller can reset backoff tries).
    func pause(tries: Int) async -> Bool {
        let ms = ComeBack.milliseconds(tries: tries)
        return await withTaskCancellationHandler {
            await withCheckedContinuation { (cont: CheckedContinuation<Bool, Never>) in
                lock.lock()
                if Task.isCancelled {
                    lock.unlock()
                    cont.resume(returning: false)
                    return
                }
                continuation = cont
                let task = Task.detached { [weak self] in
                    try? await Task.sleep(nanoseconds: ms * 1_000_000)
                    self?.resumeIfWaiting(woken: false)
                }
                timerTask = task
                lock.unlock()
            }
        } onCancel: {
            self.resumeIfWaiting(woken: false)
        }
    }

    func wake() {
        resumeIfWaiting(woken: true)
    }

    private func resumeIfWaiting(woken: Bool) {
        lock.lock()
        let cont = continuation
        continuation = nil
        let task = timerTask
        timerTask = nil
        lock.unlock()
        task?.cancel()
        cont?.resume(returning: woken)
    }
}

/// Lightweight `NWPathMonitor` wrapper that notifies sockets immediately when connectivity returns or switches interfaces.
final class NetworkPathWatcher: @unchecked Sendable {
    private let lock = NSLock()
    private var monitor: NWPathMonitor?
    private var hasObservedPath = false
    private var lastSatisfied = false
    private var lastInterfaceKey = ""

    func start(onSatisfied: @escaping @Sendable () -> Void) {
        stop()
        let m = NWPathMonitor()
        m.pathUpdateHandler = { [weak self] path in
            guard let self else { return }
            let satisfied = path.status == .satisfied
            let ifaceKey = "\(path.usesInterfaceType(.wifi))-\(path.usesInterfaceType(.cellular))-\(path.usesInterfaceType(.wiredEthernet))"
            self.lock.lock()
            let observed = self.hasObservedPath
            let wasSatisfied = self.lastSatisfied
            let prevIface = self.lastInterfaceKey
            self.hasObservedPath = true
            self.lastSatisfied = satisfied
            self.lastInterfaceKey = ifaceKey
            self.lock.unlock()
            if observed && satisfied && (!wasSatisfied || prevIface != ifaceKey) {
                onSatisfied()
            }
        }
        lock.lock()
        monitor = m
        lock.unlock()
        m.start(queue: DispatchQueue(label: "gg.rooftop.netpath", qos: .utility))
    }

    func stop() {
        lock.lock()
        let m = monitor
        monitor = nil
        hasObservedPath = false
        lock.unlock()
        m?.cancel()
    }

    deinit {
        stop()
    }
}

/// A server that has not let us in for a while. An update is over in seconds and is nobody's error: it is told once, when
/// it lasts (the same rule in every app: `ws.rs`, `ComeBack.kt`). The tries count too: a phone that slept through the
/// minute has not been refused for a minute.
struct Absence {
    private var since: TimeInterval?
    private var fails = 0
    private var told = false

    mutating func over() { self = Absence() }

    /// One more try that failed. True the one time it is to be told.
    mutating func failed(at now: TimeInterval) -> Bool {
        let first = since ?? now
        since = first
        fails += 1
        let tell = !told && fails >= 10 && now - first >= 60
        if tell { told = true }
        return tell
    }
}
