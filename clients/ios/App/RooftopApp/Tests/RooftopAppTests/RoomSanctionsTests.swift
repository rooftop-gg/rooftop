import XCTest
@testable import RooftopApp

final class RoomSanctionsTests: XCTestCase {
    private typealias VoiceRoom = RoomSanctions.VoiceRoom
    private let lobby = VoiceRoom(serverURL: "https://a.rooftop.gg", channel: "lobby")

    func testASanctionHoldsInItsRoomOnly() {
        var sanctions = RoomSanctions()
        sanctions.mute(true, in: lobby)
        XCTAssertTrue(sanctions.held(in: lobby) == (true, false))
        XCTAssertTrue(sanctions.held(in: VoiceRoom(serverURL: "https://a.rooftop.gg/", channel: "lobby")) == (true, false))
        XCTAssertTrue(sanctions.held(in: VoiceRoom(serverURL: "https://a.rooftop.gg", channel: "other")) == (false, false))
        XCTAssertTrue(sanctions.held(in: VoiceRoom(serverURL: "https://b.rooftop.gg", channel: "lobby")) == (false, false))
    }

    func testEachSanctionIsLiftedOnItsOwn() {
        var sanctions = RoomSanctions()
        sanctions.mute(true, in: lobby)
        sanctions.deafen(true, in: lobby)
        sanctions.mute(false, in: lobby)
        XCTAssertTrue(sanctions.held(in: lobby) == (false, true))
        sanctions.deafen(false, in: lobby)
        XCTAssertTrue(sanctions.held(in: lobby) == (false, false))
    }

    func testANewConnectionForgetsThoseOfItsServerOnly() {
        let elsewhere = VoiceRoom(serverURL: "https://b.rooftop.gg", channel: "lobby")
        var sanctions = RoomSanctions()
        sanctions.mute(true, in: lobby)
        sanctions.deafen(true, in: elsewhere)
        sanctions.forget(serverURL: "https://a.rooftop.gg/")
        XCTAssertTrue(sanctions.held(in: lobby) == (false, false))
        XCTAssertTrue(sanctions.held(in: elsewhere) == (false, true))
    }
}
