import Foundation

/// What the player is told.
enum WatchCommand: Equatable, Sendable {
    /// A frame of its own for this video, in place of what was there.
    case youTube(URL)
    /// Twitch's player, with its script.
    case twitch(WatchVideo, startSec: Int, playing: Bool, muted: Bool)
    /// Another channel in the player already there.
    case channel(String)
    /// Twitch's plain frame, which cannot be told anything.
    case frame(URL)
    case play
    case pause
    case seek(Double)
    case sound(muted: Bool)
    case clear
}

/// What the player says.
enum WatchEvent: Equatable, Sendable {
    /// It can be told things.
    case ready
    /// YouTube's numbers: 0 ended, 1 playing, 2 paused.
    case state(Int)
    case time(Double)
    case muted(Bool)
    case error(code: Int, detail: String)
    /// Twitch's script did not load.
    case noScript
}

/// Keeps the player of this phone where the room is, and says to the room what its controls were used for: the rules of
/// `src/watch-ui/` (`player.ts`, `youtube.ts`, `twitch.ts`), without a screen nor a clock of its own.
struct WatchSync {
    struct Step: Equatable {
        var player: [WatchCommand] = []
        var room: [WatchOp] = []
    }
    struct Trouble: Equatable {
        let code: Int
        let detail: String
        /// Its author does not let it play elsewhere than on YouTube.
        var blocked: Bool { [100, 101, 150].contains(code) }
    }

    static let driftMs = 1_500.0

    private(set) var watch: WatchState?
    private(set) var trouble: Trouble?
    var canControl = false
    /// The app is not in front, or a phone call took the sound: what the player does then is the system's doing, not a
    /// choice, and the room is not told.
    private var aside = false
    /// The app is behind: nothing plays, as the players' own rules ask.
    private var behind = false
    /// Our own choice, and being deafened, which silences the video too.
    private(set) var silenced = false
    private(set) var deafened = false
    var muted: Bool { silenced || deafened }
    /// We started this one: the room's clock is set to when it really began here.
    var startedHere = false

    /// The system stopped the player (headphones taken off, another sound): it stays so, here only, until someone starts it.
    private(set) var stopped = false
    /// The last time a finger was on the player: without one, what the player does is nobody's choice.
    private var touchedAt = -Double.infinity
    /// Jumps in a row to catch the room up, and the last one.
    private var hops = 0
    private var hoppedAt = 0.0

    private enum Mounted { case nothing, youTube, twitch, frame, silentClip }
    private var mounted = Mounted.nothing
    private var video: WatchVideo?
    private var signature: WatchState?
    private var ready = false
    private var playerState = -1
    private var atSec = 0.0
    private var heardAt = 0.0
    private var quietUntil = 0.0
    private var soundQuietUntil = 0.0
    private var framePlaying = true
    private var mainHostFor: WatchVideo?
    private var retried: (video: WatchVideo, at: Double)?

    /// A clip cannot be muted: without sound, it is taken away.
    var isSilentClip: Bool { mounted == .silentClip }

    // MARK: - What the room says

    /// Nil when nothing is watched, or when the player must not be there.
    mutating func room(_ next: WatchState?, now: Double) -> Step {
        var step = Step()
        guard let next else {
            if mounted != .nothing { step.player.append(.clear) }
            let kept = self
            self = WatchSync()
            (canControl, startedHere) = (kept.canControl, kept.startedHere)
            (aside, behind, silenced, deafened) = (kept.aside, kept.behind, kept.silenced, kept.deafened)
            return step
        }
        watch = next
        if behind { return step }
        guard mounted != .nothing, video == next.video else {
            mount(next, now, &step)
            return step
        }
        // The other changes (the queue, the title, a right) leave the player alone.
        if let last = signature, last.playing == next.playing, last.live == next.live, last.atMs == next.atMs, last.updatedAt == next.updatedAt { return step }
        guard !aside, next.video.hasTime(live: next.live) || mounted == .youTube else { return step }
        switch mounted {
        case .youTube: follow(next, now, &step)
        // Until it is ready it cannot be told: it takes the room's state then.
        case .twitch: if ready { follow(next, now, &step) }
        case .frame:
            signature = next
            if framePlaying != next.playing || abs(atSec * 1000 - next.positionMs(at: now)) > Self.driftMs { mountFrame(next, now, &step) }
        case .nothing, .silentClip: break
        }
        return step
    }

    private mutating func follow(_ next: WatchState, _ now: Double, _ step: inout Step) {
        signature = next
        if stopped, next.playing { return }
        quietUntil = now + 1_400
        let there = next.positionMs(at: now)
        if !next.live, abs(here(now) * 1000 - there) > Self.driftMs { jump(there / 1000, now, &step) }
        step.player.append(next.playing ? .play : .pause)
    }

    private mutating func jump(_ sec: Double, _ now: Double, _ step: inout Step) {
        atSec = sec
        heardAt = now
        step.player.append(.seek(sec))
    }

    private mutating func mount(_ next: WatchState, _ now: Double, _ step: inout Step) {
        let canSwitch = mounted == .twitch && ready
        if video != next.video { retried = nil }
        trouble = nil
        video = next.video
        signature = next
        ready = false
        playerState = -1
        heardAt = 0
        hops = 0
        let plays = !stopped && !behind
        let sec = next.positionMs(at: now) / 1000
        // One that has just begun starts at its first picture.
        atSec = sec < 2 ? 0 : sec.rounded(.down)
        if next.live || next.video.provider == .twitch { startedHere = false }
        switch (next.video.provider, next.video.kind) {
        case (.youtube, _):
            mounted = .youTube
            quietUntil = now + 1_400
            step.player.append(.youTube(WatchEmbed.youTube(next.video.id, startSec: Int(atSec), playing: next.playing && plays, muted: muted, mainHost: mainHostFor == next.video)))
        case (.twitch, .clip?):
            mountFrame(next, now, &step)
        case (.twitch, let kind):
            mounted = .twitch
            quietUntil = now + 2_500
            if canSwitch, kind == .live {
                ready = true
                step.player.append(.channel(next.video.id))
            } else {
                step.player.append(.twitch(next.video, startSec: Int(sec), playing: (kind == .live || next.playing) && plays, muted: muted))
            }
        }
    }

    private mutating func mountFrame(_ next: WatchState, _ now: Double, _ step: inout Step) {
        signature = next
        atSec = next.positionMs(at: now) / 1000
        framePlaying = next.playing
        if next.video.kind == .clip, muted {
            mounted = .silentClip
            step.player.append(.clear)
        } else {
            mounted = .frame
            step.player.append(.frame(WatchEmbed.twitch(next.video, startSec: Int(atSec), playing: next.playing && !stopped, muted: muted)))
        }
    }

    // MARK: - What the player says

    /// A finger on the player, or just off it.
    mutating func touched(now: Double) {
        touchedAt = now
        // A plain frame does not say that it was started.
        if mounted == .frame { stopped = false }
    }

    private func chosen(_ now: Double) -> Bool { now - touchedAt < 2_500 }

    mutating func heard(_ event: WatchEvent, now: Double) -> Step {
        var step = Step()
        guard let watch, mounted == .youTube || mounted == .twitch else { return step }
        switch event {
        case .ready:
            ready = true
            soundQuietUntil = now + 900
            step.player.append(.sound(muted: muted))
            if behind {
                // It loaded while the app was left, and would start by itself.
                step.player.append(.pause)
            } else if mounted == .youTube {
                quietUntil = now + 1_200
                signature = watch
                if !aside { step.player.append(watch.playing && !stopped ? .play : .pause) }
            } else if watch.video.kind == .vod, !aside {
                // Loading took time: the room went on.
                follow(watch, now, &step)
            }
        case .noScript where behind:
            mounted = .nothing
            step.player.append(.clear)
        case .noScript:
            mountFrame(watch, now, &step)
        case .muted(let on):
            guard now > soundQuietUntil, on != muted else { break }
            if deafened {
                soundQuietUntil = now + 900
                step.player.append(.sound(muted: true))
            } else {
                silenced = on
            }
        case .error(let code, let detail):
            failed(watch, code, detail, now, &step)
        case .time(let sec):
            guard sec.isFinite, sec >= 0 else { break }
            let before = (sec: atSec, at: heardAt)
            atSec = sec
            heardAt = now
            guard !aside, !watch.live, canControl, chosen(now), now > quietUntil, before.at > 0, playerState != -1,
                  Self.isScrub(from: before.sec, to: sec, elapsedMs: now - before.at, playing: playerState == 1) else { break }
            startedHere = false
            quietUntil = now + 1_500
            step.room.append(.seek(atMs: Int(sec * 1000)))
        case .state(let state):
            changed(watch, to: state, now, &step)
        }
        return step
    }

    private mutating func changed(_ watch: WatchState, to state: Int, _ now: Double, _ step: inout Step) {
        if behind, state == 1 { step.player.append(.pause) }
        guard state != playerState, mounted == .youTube || watch.video.hasTime(live: watch.live) else { return }
        playerState = state
        if state == 1 {
            trouble = nil
            if !behind { stopped = false }
            if startedHere {
                startedHere = false
                let late = watch.positionMs(at: now) / 1000
                // It took time to load: the room is set back to its beginning, so that nobody misses it.
                if !aside, canControl, !watch.live, watch.atMs == 0, atSec < 1.5, late > 1.5, late < 15 {
                    quietUntil = now + 1_500
                    step.room.append(.seek(atMs: Int(atSec * 1000)))
                    return
                }
            }
        }
        guard !aside, now > quietUntil else { return }
        let at = Int(atSec * 1000)
        switch state {
        case 0 where canControl && !watch.live:
            quietUntil = now + 1_500
            step.room.append(.next(ended: watch.video.id))
        case 1 where !watch.playing:
            quietUntil = now + 900
            if canControl, chosen(now) { step.room.append(.play(atMs: at)) } else { step.player.append(.pause) }
        case 2 where watch.playing && !chosen(now):
            stopped = true
        case 2 where watch.playing:
            quietUntil = now + 900
            if canControl { step.room.append(.pause(atMs: at)) } else { step.player.append(.play) }
        default: break
        }
    }

    private mutating func failed(_ watch: WatchState, _ code: Int, _ detail: String, _ now: Double, _ step: inout Step) {
        guard mounted == .youTube, trouble == nil else { return }
        if detail == "auth" || code == 153, mainHostFor != watch.video {
            mainHostFor = watch.video
            mount(watch, now, &step)
        } else if code == 5 || detail.lowercased().hasPrefix("ump."), watch.playing, retried.map({ now - $0.at > 30_000 }) ?? true {
            retried = (watch.video, now)
            mount(watch, now, &step)
        } else {
            trouble = Trouble(code: code, detail: detail)
        }
    }

    /// Someone moved in the video, as opposed to it playing on, or stalling.
    static func isScrub(from before: Double, to next: Double, elapsedMs: Double, playing: Bool) -> Bool {
        if next < before - 0.8 { return true }
        if next <= 0.5, before >= 1.2 { return true }
        return next - (playing ? before + min(max(elapsedMs / 1000, 0), 30) : before) > 2
    }

    // MARK: - Each second, and the buttons

    /// Brings back a player that fell behind, or that missed a play or a pause.
    mutating func tick(now: Double) -> Step {
        var step = Step()
        guard let watch, !aside, !stopped, now > quietUntil else { return step }
        if mounted == .youTube, playerState != -1 {
            if watch.playing ? playerState == 2 : playerState == 1 {
                quietUntil = now + 1_400
                step.player.append(watch.playing ? .play : .pause)
                return step
            }
            guard playerState == 1 else { return step }
        } else if mounted != .twitch || !ready || !watch.video.hasTime(live: watch.live) {
            return step
        }
        guard watch.playing, !watch.live, heardAt > 0, now - heardAt <= 2_500 else { return step }
        let there = watch.positionMs(at: now)
        if abs(here(now) * 1000 - there) <= Self.driftMs {
            // Just after a jump it always looks right.
            if now - hoppedAt > 10_000 { hops = 0 }
        } else if hops == 0 || now - hoppedAt > min(5_000 * pow(2, Double(hops - 1)), 60_000) {
            // On a slow network each jump loads again, and falls behind again: they come further and further apart.
            hops += 1
            hoppedAt = now
            quietUntil = now + 1_400
            jump(there / 1000, now, &step)
        }
        return step
    }

    /// Where this phone's player is, in seconds: what it last said, and the time since when it plays.
    private func here(_ now: Double) -> Double {
        atSec + (heardAt > 0 && playerState == 1 ? min(max(now - heardAt, 0), 2_500) / 1000 : 0)
    }

    /// Our play or pause button. A player that says nothing yet leaves the room where it is.
    func toggle(now: Double) -> WatchOp? {
        guard let watch, watch.video.hasTime(live: watch.live) || watch.video.provider == .youtube else { return nil }
        let at = Int(heardAt > 0 && now - heardAt <= 2_500 ? atSec * 1000 : watch.positionMs(at: now))
        return watch.playing ? .pause(atMs: at) : .play(atMs: at)
    }

    /// Starts again what the system stopped, here only, where the room is.
    mutating func resume(now: Double) -> Step {
        var step = Step()
        stopped = false
        hops = 0
        if let watch { follow(watch, now, &step) }
        return step
    }

    /// The sound, for us alone.
    mutating func sound(silenced off: Bool, deafened deaf: Bool, now: Double) -> Step {
        var step = Step()
        let before = muted
        (silenced, deafened) = (off, deaf)
        let on = muted
        guard on != before else { return step }
        soundQuietUntil = now + 900
        switch mounted {
        case .youTube, .twitch: step.player.append(.sound(muted: on))
        case .frame, .silentClip: if let watch { mountFrame(watch, now, &step) }
        case .nothing: break
        }
        return step
    }

    /// The same video again: « Retry », « Re-sync », or a player that died.
    mutating func again(now: Double) -> Step {
        var step = Step()
        guard let watch else { return step }
        stopped = false
        if mounted == .twitch, ready, watch.video.kind == .vod {
            follow(watch, now, &step)
        } else if mounted == .twitch, ready, watch.video.kind == .live {
            step.player.append(.channel(watch.video.id))
        } else {
            retried = (watch.video, now)
            mount(watch, now, &step)
        }
        return step
    }

    /// The page of the player is gone: nothing is left to be told anything.
    mutating func lost(now: Double) -> Step {
        mounted = .nothing
        return behind ? Step() : again(now: now)
    }

    /// Whether the app is in front, with the sound of the call; and whether it is behind, where nothing plays.
    mutating func place(aside away: Bool, behind hidden: Bool, now: Double) -> Step {
        guard away != aside || hidden != behind else { return Step() }
        var step = Step()
        let was = (aside: aside, behind: behind)
        (aside, behind) = (away, hidden)
        signature = nil
        if hidden, !was.behind {
            switch mounted {
            case .youTube, .twitch: step.player.append(.pause)
            case .frame:
                mounted = .nothing
                step.player.append(.clear)
            case .nothing, .silentClip: break
            }
        } else if !away, !hidden, let watch {
            step = room(watch, now: now)
            // A live goes back to what is said now.
            if was.behind, mounted == .twitch, watch.video.kind == .live, step.player.isEmpty { step.player.append(contentsOf: [.channel(watch.video.id), .play]) }
        }
        return step
    }
}
