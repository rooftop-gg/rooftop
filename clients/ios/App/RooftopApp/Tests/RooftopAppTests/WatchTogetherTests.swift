import XCTest
@testable import RooftopApp

final class WatchTogetherTests: XCTestCase {
    private let clip = "dQw4w9WgXcQ"
    private let t0 = 1_700_000_000_000.0

    private func state(_ json: String) throws -> WatchState { try JSONDecoder().decode(WatchState.self, from: Data(json.utf8)) }

    private func playing(_ id: String = "dQw4w9WgXcQ", atMs: Double = 0, on: Bool = true, live: Bool = false, twitch kind: String? = nil) throws -> WatchState {
        try state("""
        {"videoId":"\(id)",\(kind.map { "\"provider\":\"twitch\",\"kind\":\"\($0)\"," } ?? "")"title":"A","playing":\(on),"atMs":\(atMs),"updatedAt":\(t0),"live":\(live),"by":"Ayk","hostOnly":false,"queue":[]}
        """)
    }

    /// A player that is there and plays at `sec`.
    private func following(_ watch: WatchState, at sec: Double, now: Double, leads: Bool) -> WatchSync {
        var sync = WatchSync()
        sync.canControl = leads
        _ = sync.room(watch, now: now - 10_000)
        _ = sync.heard(.ready, now: now - 9_000)
        _ = sync.heard(.time(max(0, sec - 1)), now: now - 1_000)
        _ = sync.heard(.state(watch.playing ? 1 : 2), now: now - 1_000)
        _ = sync.heard(.time(sec), now: now)
        return sync
    }

    // MARK: - What the server says

    func testAStateIsReadWithItsQueue() throws {
        let watch = try state("""
        {"videoId":"dQw4w9WgXcQ","title":"One","playing":true,"atMs":4000,"updatedAt":1000,"by":"Ayk","hostOnly":true,
         "queue":[{"id":"a","videoId":"shroud","provider":"twitch","kind":"live","title":"S","addedBy":"N","live":true},
                  {"id":"b","videoId":"https://evil.example","title":"X","addedBy":"N"}]}
        """)
        XCTAssertEqual(watch.video, WatchVideo(provider: .youtube, kind: nil, id: clip))
        XCTAssertTrue(watch.hostOnly)
        XCTAssertEqual(watch.queue.map(\.id), ["a"], "an id that no provider gives is never kept")
        XCTAssertEqual(watch.positionMs(at: 3_500), 6_500)
    }

    func testAnUnknownPlayerOrIDIsNotAState() {
        XCTAssertThrowsError(try state(#"{"videoId":"dQw4w9WgXcQ","provider":"vimeo","title":"X"}"#))
        XCTAssertThrowsError(try state(#"{"videoId":"../../evil","title":"X"}"#))
        XCTAssertThrowsError(try state(#"{"videoId":"a&b","provider":"twitch","kind":"clip","title":"X"}"#))
    }

    func testPositionOfAPauseAndOfALive() throws {
        XCTAssertEqual(try playing(atMs: 5_000, on: false).positionMs(at: t0 + 9_000), 5_000)
        XCTAssertEqual(try playing(live: true).positionMs(at: t0 + 9_000), 0)
        XCTAssertEqual(WatchState.clock(3_723_000), "1:02:03")
        XCTAssertEqual(WatchState.clock(63_000), "1:03")
    }

    // MARK: - Links

    func testOnlyTheLinksOfTheWebAreAccepted() {
        let id = clip
        for link in [id, "https://www.youtube.com/watch?v=\(id)&t=3", "youtu.be/\(id)", "https://m.youtube.com/shorts/\(id)", "https://music.youtube.com/watch?v=\(id)", "http://youtube-nocookie.com/embed/\(id)"] {
            XCTAssertEqual(WatchLink.target(link)?.video, WatchVideo(provider: .youtube, kind: nil, id: id), link)
        }
        for link in ["", "https://vimeo.com/1234567", "https://youtube.com.evil.example/watch?v=\(id)", "https://evil.example/?u=youtube.com/watch?v=\(id)", "javascript:alert(1)", "file:///etc/passwd",
                     "https://youtube.com/watch?v=short", "https://www.twitch.tv/directory", "https://twitch.tv/", "https://example.com/film.mp4", String(repeating: "a", count: 600)] {
            XCTAssertNil(WatchLink.target(link), link)
        }
    }

    func testTwitchLinks() {
        XCTAssertEqual(WatchLink.target("https://twitch.tv/Shroud"), WatchTarget(video: WatchVideo(provider: .twitch, kind: .live, id: "shroud")!, title: "Shroud · Twitch", live: true))
        XCTAssertEqual(WatchLink.target("twitch:@shroud")?.video.id, "shroud")
        XCTAssertEqual(WatchLink.target("https://www.twitch.tv/videos/123456789")?.video.kind, .vod)
        XCTAssertEqual(WatchLink.target("https://clips.twitch.tv/Some-Slug_1")?.title, "Clip Twitch")
        XCTAssertEqual(WatchLink.target("https://m.twitch.tv/shroud/clip/SomeSlug")?.title, "shroud · Clip Twitch")
    }

    func testWhatIsAskedOfTheServer() {
        let twitch = WatchOp.start(WatchLink.target("twitch.tv/shroud")!).message(channel: "r") as NSDictionary
        XCTAssertEqual(twitch, ["t": "watch", "channel": "r", "op": "start", "videoId": "shroud", "provider": "twitch", "kind": "live", "title": "shroud · Twitch", "live": true] as NSDictionary)
        XCTAssertEqual(WatchOp.queueAdd(WatchLink.target(clip)!).message(channel: "r") as NSDictionary, ["t": "watch", "channel": "r", "op": "queue_add", "videoId": clip] as NSDictionary)
        XCTAssertEqual(WatchOp.next(ended: nil).message(channel: "r") as NSDictionary, ["t": "watch", "channel": "r", "op": "next"] as NSDictionary)
    }

    func testPlayersAreTheOfficialOnes() {
        XCTAssertEqual(WatchEmbed.youTube(clip, startSec: 42, playing: true, muted: false, mainHost: false).absoluteString,
                       "https://www.youtube-nocookie.com/embed/\(clip)?enablejsapi=1&rel=0&modestbranding=1&playsinline=1&fs=0&autoplay=1&start=42&origin=https://rooftop.gg")
        XCTAssertEqual(WatchEmbed.twitch(WatchVideo(provider: .twitch, kind: .vod, id: "123456")!, startSec: 3_723, playing: false, muted: true).absoluteString,
                       "https://player.twitch.tv/?video=123456&parent=rooftop.gg&autoplay=false&muted=true&time=1h2m3s")
        XCTAssertFalse(WatchEmbed.fits(.twitch, width: 393, height: 300))
        XCTAssertTrue(WatchEmbed.fits(.youtube, width: 393, height: 221))
    }

    // MARK: - Keeping up with the room

    func testComingInLateStartsWhereTheRoomIs() throws {
        var sync = WatchSync()
        let step = sync.room(try playing(atMs: 10_000), now: t0 + 50_000)
        XCTAssertEqual(step.player, [.youTube(WatchEmbed.youTube(clip, startSec: 60, playing: true, muted: false, mainHost: false))])
        XCTAssertTrue(step.room.isEmpty)
    }

    func testAPauseAndAJumpOfTheRoomAreFollowed() throws {
        var sync = following(try playing(), at: 20, now: t0 + 20_000, leads: false)
        XCTAssertEqual(sync.room(try playing(atMs: 20_400, on: false), now: t0 + 20_500).player, [.pause])
        XCTAssertEqual(sync.room(try playing(atMs: 90_000, on: false), now: t0 + 21_000).player, [.seek(90), .pause])
        XCTAssertEqual(sync.room(try playing(atMs: 90_000, on: false), now: t0 + 21_100), WatchSync.Step(), "the same state again changes nothing")
    }

    func testADriftIsCorrectedAndASmallOneIsNot() throws {
        var near = following(try playing(), at: 59, now: t0 + 60_000, leads: false)
        XCTAssertEqual(near.tick(now: t0 + 60_000), WatchSync.Step())
        var far = following(try playing(), at: 50, now: t0 + 60_000, leads: true)
        XCTAssertEqual(far.tick(now: t0 + 60_000), WatchSync.Step(player: [.seek(60)]))
        XCTAssertEqual(far.tick(now: t0 + 60_500), WatchSync.Step(), "left the time to get there")
    }

    func testWhoLeadsMovesTheRoomAndTheOthersAreBroughtBack() throws {
        var leads = following(try playing(), at: 20, now: t0 + 20_000, leads: true)
        leads.touched(now: t0 + 20_000)
        XCTAssertEqual(leads.heard(.state(2), now: t0 + 20_100).room, [.pause(atMs: 20_000)])
        var jumps = following(try playing(), at: 20, now: t0 + 20_000, leads: true)
        jumps.touched(now: t0 + 20_000)
        XCTAssertEqual(jumps.heard(.time(80), now: t0 + 20_200).room, [.seek(atMs: 80_000)])

        var watches = following(try playing(), at: 20, now: t0 + 20_000, leads: false)
        watches.touched(now: t0 + 20_000)
        XCTAssertEqual(watches.heard(.state(2), now: t0 + 20_100), WatchSync.Step(player: [.play]))
        var strays = following(try playing(), at: 20, now: t0 + 20_000, leads: false)
        XCTAssertEqual(strays.heard(.time(80), now: t0 + 20_200), WatchSync.Step())
        XCTAssertEqual(strays.tick(now: t0 + 20_300).player, [.seek(20.3)])
    }

    func testTheEndAsksForTheNextOne() throws {
        var leads = following(try playing(), at: 200, now: t0 + 200_000, leads: true)
        XCTAssertEqual(leads.heard(.state(0), now: t0 + 200_100).room, [.next(ended: clip)])
        var watches = following(try playing(), at: 200, now: t0 + 200_000, leads: false)
        XCTAssertEqual(watches.heard(.state(0), now: t0 + 200_100), WatchSync.Step())
        XCTAssertEqual(watches.room(nil, now: t0 + 200_200).player, [.clear])
    }

    func testAnotherVideoTakesThePlaceOfTheOneBefore() throws {
        var sync = following(try playing(), at: 20, now: t0 + 20_000, leads: true)
        let step = sync.room(try playing("shroud", live: true, twitch: "live"), now: t0 + 20_100)
        XCTAssertEqual(step.player, [.twitch(WatchVideo(provider: .twitch, kind: .live, id: "shroud")!, startSec: 0, playing: true, muted: false)])
        _ = sync.heard(.ready, now: t0 + 21_000)
        XCTAssertEqual(sync.room(try playing("ninja", live: true, twitch: "live"), now: t0 + 22_000).player, [.channel("ninja")])
    }

    /// The system pauses the video by itself when the app leaves: this must never pause it for everyone.
    func testLeavingTheAppPausesHereOnly() throws {
        var sync = following(try playing(), at: 20, now: t0 + 20_000, leads: true)
        XCTAssertEqual(sync.place(aside: true, behind: false, now: t0 + 20_100), WatchSync.Step())
        XCTAssertEqual(sync.heard(.state(2), now: t0 + 25_000), WatchSync.Step())
        XCTAssertEqual(sync.place(aside: true, behind: true, now: t0 + 25_100).player, [.pause])
        XCTAssertEqual(sync.room(try playing(atMs: 60_000), now: t0 + 26_000), WatchSync.Step(), "nothing starts behind")
        XCTAssertEqual(sync.tick(now: t0 + 30_000), WatchSync.Step())
        XCTAssertEqual(sync.place(aside: false, behind: false, now: t0 + 40_000), WatchSync.Step(player: [.seek(100), .play]))
    }

    /// Headphones taken off, another app's sound: nobody chose it.
    func testAPauseOfTheSystemStaysHere() throws {
        for leads in [true, false] {
            var sync = following(try playing(), at: 20, now: t0 + 20_000, leads: leads)
            XCTAssertEqual(sync.heard(.state(2), now: t0 + 20_100), WatchSync.Step())
            XCTAssertTrue(sync.stopped)
            XCTAssertEqual(sync.tick(now: t0 + 30_000), WatchSync.Step(), "the speaker does not start by itself")
            XCTAssertEqual(sync.room(try playing(atMs: 60_000), now: t0 + 31_000), WatchSync.Step())
            XCTAssertEqual(sync.resume(now: t0 + 40_000), WatchSync.Step(player: [.seek(100), .play]))
            XCTAssertFalse(sync.stopped)
        }
        var paused = following(try playing(on: false), at: 0, now: t0 + 20_000, leads: true)
        XCTAssertEqual(paused.heard(.state(1), now: t0 + 20_100), WatchSync.Step(player: [.pause]), "nor does the system start it for everyone")
    }

    /// Each jump takes three seconds to load: the player is always as late again.
    func testJumpsOfASlowNetworkComeFurtherAndFurtherApart() throws {
        var sync = following(try playing(), at: 17, now: t0 + 20_000, leads: true)
        var jumps: [Double] = []
        for second in 20..<140 {
            let now = t0 + Double(second) * 1_000
            _ = sync.heard(.time(Double(second) - 3), now: now)
            let step = sync.tick(now: now + 100)
            XCTAssertTrue(step.room.isEmpty)
            if !step.player.isEmpty { jumps.append(Double(second)) }
        }
        XCTAssertLessThanOrEqual(jumps.count, 6)
        XCTAssertGreaterThan(jumps.count, 1)
        let gaps = zip(jumps.dropFirst(), jumps).map { $0 - $1 }
        XCTAssertEqual(gaps, gaps.sorted())
    }

    func testAVideoStillLoadingWhenTheAppIsLeftDoesNotStart() throws {
        for twitch in [nil, "vod", "live"] {
            var sync = WatchSync()
            _ = sync.room(try playing(twitch == nil ? clip : "123456", live: twitch == "live", twitch: twitch), now: t0)
            _ = sync.place(aside: true, behind: true, now: t0 + 500)
            XCTAssertEqual(sync.heard(.ready, now: t0 + 2_000).player, [.sound(muted: false), .pause])
            XCTAssertEqual(sync.heard(.state(1), now: t0 + 3_000), WatchSync.Step(player: [.pause]))
            XCTAssertTrue(sync.place(aside: false, behind: false, now: t0 + 9_000).player.contains(.play))
        }
    }

    // MARK: - The player is never left open

    @MainActor
    private func watching(_ box: WatchPlayerBox) throws -> WatchRoom {
        let room = WatchRoom()
        let channel = try JSONDecoder().decode(Channel.self, from: Data(#"{"id":"r","name":"R","kind":"voice"}"#.utf8))
        room.hear(.welcome(PlaceWelcomePayload(serverURL: "https://a.example", me: "me", info: ServerInfo(), channels: [channel], categories: [], roles: [], members: [], uploadToken: "secret", staff: false)))
        room.hear(.watches(serverURL: "https://a.example", rooms: ["r": try playing()]))
        room.inCall(ActiveVoiceSession(isHome: false, serverURL: "https://a.example/", serverName: "A", targetID: "r", label: "R", connected: true, muted: false, deafened: false, cameraEnabled: false, serverMuted: false, serverDeafened: false, e2eeStatus: .off, e2eeEpoch: 0, privacyCode: "", unverifiedPeers: [], startedAt: Date()))
        room.join()
        room.show(in: box)
        XCTAssertTrue(room.isOpen)
        return room
    }

    @MainActor
    func testTheRoomsThatWatchAreKnownOutOfTheCall() throws {
        let url = "https://a.example"
        let room = WatchRoom()
        let channel = try JSONDecoder().decode(Channel.self, from: Data(#"{"id":"r","name":"R","kind":"voice"}"#.utf8))
        room.hear(.welcome(PlaceWelcomePayload(serverURL: url, me: "me", info: ServerInfo(), channels: [channel], categories: [], roles: [], members: [], uploadToken: "secret", staff: false)))
        XCTAssertEqual(room.rooms(on: url), [])
        room.hear(.watch(serverURL: url, channel: "r", state: try playing()))
        XCTAssertEqual(room.rooms(on: url), ["r"])
        XCTAssertEqual(room.rooms(on: "https://b.example"), [])
        room.hear(.watch(serverURL: url, channel: "r", state: nil))
        XCTAssertEqual(room.rooms(on: url), [])
    }

    @MainActor
    func testLeavingTheCallOrTheAccountClosesThePlayer() throws {
        let box = WatchPlayerBox(frame: CGRect(x: 0, y: 0, width: 393, height: 221))
        let left = try watching(box)
        left.inCall(nil)
        XCTAssertFalse(left.isOpen)
        XCTAssertFalse(left.joined)

        let out = try watching(box)
        XCTAssertEqual(out.servers["https://a.example"]?.token, "secret")
        out.forget()
        XCTAssertFalse(out.isOpen)
        XCTAssertTrue(out.servers.isEmpty, "no key of the account before")
        XCTAssertNil(out.watch)
    }

    @MainActor
    func testAPlaceThatGoesAwayClosesThePlayer() async throws {
        var box: WatchPlayerBox? = WatchPlayerBox(frame: CGRect(x: 0, y: 0, width: 393, height: 221))
        let gone = try watching(box!)
        // Freed without a word.
        box = nil
        try await Task.sleep(nanoseconds: 2_500_000_000)
        XCTAssertFalse(gone.isOpen)

        let kept = WatchPlayerBox(frame: CGRect(x: 0, y: 0, width: 393, height: 221))
        let left = try watching(kept)
        kept.watching = left
        kept.didMoveToWindow()
        try await Task.sleep(nanoseconds: 900_000_000)
        XCTAssertFalse(left.isOpen, "out of the window")
    }

    func testAVideoSlowToLoadStartsAgainForEveryoneFromWhoLaunchedIt() throws {
        var sync = WatchSync()
        sync.canControl = true
        sync.startedHere = true
        _ = sync.room(try playing(), now: t0)
        _ = sync.heard(.time(0.2), now: t0 + 5_000)
        XCTAssertEqual(sync.heard(.state(1), now: t0 + 5_000).room, [.seek(atMs: 200)])
    }

    func testSilence() throws {
        var sync = following(try playing(), at: 20, now: t0 + 20_000, leads: true)
        XCTAssertEqual(sync.sound(silenced: false, deafened: true, now: t0 + 20_100).player, [.sound(muted: true)])
        XCTAssertEqual(sync.heard(.muted(false), now: t0 + 22_000).player, [.sound(muted: true)], "deafened hears nothing, whatever the player's own button says")
        XCTAssertEqual(sync.sound(silenced: false, deafened: false, now: t0 + 23_000).player, [.sound(muted: false)])
        XCTAssertFalse(sync.silenced)

        var clip = WatchSync()
        _ = clip.room(try playing("SomeSlug", twitch: "clip"), now: t0)
        XCTAssertEqual(clip.sound(silenced: true, deafened: false, now: t0).player, [.clear])
        XCTAssertTrue(clip.isSilentClip)
    }

    func testErrors() throws {
        var sync = following(try playing(), at: 20, now: t0 + 20_000, leads: true)
        XCTAssertEqual(sync.heard(.error(code: 153, detail: ""), now: t0 + 20_000).player,
                       [.youTube(WatchEmbed.youTube(clip, startSec: 20, playing: true, muted: false, mainHost: true))])
        XCTAssertNil(sync.trouble)
        XCTAssertEqual(sync.heard(.error(code: 150, detail: ""), now: t0 + 21_000), WatchSync.Step())
        XCTAssertEqual(sync.trouble?.blocked, true)
        XCTAssertEqual(sync.again(now: t0 + 22_000).player.count, 1)
        XCTAssertNil(sync.trouble)
    }

    func testTheButtonLeavesTheRoomWhereItIsWhenThePlayerSaysNothing() throws {
        var sync = WatchSync()
        _ = sync.room(try playing(atMs: 10_000), now: t0)
        XCTAssertEqual(sync.toggle(now: t0 + 5_000), .pause(atMs: 15_000))
        _ = sync.room(try playing("shroud", live: true, twitch: "live"), now: t0)
        XCTAssertNil(sync.toggle(now: t0))
    }
}
