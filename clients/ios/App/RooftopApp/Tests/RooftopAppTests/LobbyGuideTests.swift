import XCTest
@testable import RooftopApp

@MainActor
final class LobbyGuideTests: XCTestCase {
    private func room(_ json: String) throws -> Channel { try JSONDecoder().decode(Channel.self, from: Data(json.utf8)) }

    private func model() throws -> AppModel {
        let suite = "lobby-guide-tests"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        addTeardownBlock { UserDefaults.standard.removePersistentDomain(forName: suite) }
        return AppModel(store: SessionStore(defaults: defaults, useKeychain: false), identity: .generateEphemeral())
    }

    func testFeedbackAskedInACallOpensOnceItsPageIsGoneAndOutlivesTheCall() throws {
        let app = try model()
        app.showVoiceStage = true
        app.openFeedbackWithSnapshot()
        XCTAssertFalse(app.showVoiceStage)
        XCTAssertFalse(app.showFeedback, "not while the other page is still leaving")
        app.voiceStageClosed()
        XCTAssertTrue(app.showFeedback)
        app.voice.onSessionEnded?()
        XCTAssertTrue(app.showFeedback)
    }

    func testTheLobbyIsTheVoiceRoomOfThatNameWhichIsNobodys() throws {
        XCTAssertTrue(try room(#"{"id":"v1","name":" LOBBY ","kind":"voice"}"#).isLobby)
        XCTAssertFalse(try room(#"{"id":"t1","name":"Lobby","kind":"text"}"#).isLobby)
        XCTAssertFalse(try room(#"{"id":"v2","name":"Lobby","kind":"voice","owner":"anna"}"#).isLobby)
        XCTAssertFalse(try room(#"{"id":"v3","name":"Lobby 2","kind":"voice"}"#).isLobby)
    }

    func testItIsFoundByItsCallOrItsConversationOnTheServerOnScreen() throws {
        let app = try model()
        app.channels = [try room(#"{"id":"chat","name":"Lobby","kind":"text"}"#), try room(#"{"id":"v1","name":"Lobby","kind":"voice","textId":"chat"}"#)]
        XCTAssertTrue(app.isLobby("v1", on: app.activeServerURL))
        XCTAssertTrue(app.isLobby("chat", on: app.activeServerURL + "/"))
        XCTAssertFalse(app.isLobby("v1", on: "https://elsewhere.example"))
        XCTAssertFalse(app.isLobby("gone", on: app.activeServerURL))
    }

    func testANewRoomIsOfferedOnlyToWhoMayMakeOne() {
        XCTAssertEqual(LobbyCard.offered(mayMakeRooms: true).map(\.rawValue), ["profile", "create_room", "feedback"])
        XCTAssertEqual(LobbyCard.offered(mayMakeRooms: false), [.profile, .feedback])
    }
}
