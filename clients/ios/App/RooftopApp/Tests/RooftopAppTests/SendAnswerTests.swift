import XCTest
@testable import RooftopApp

final class SendAnswerTests: XCTestCase {
    private func read(_ json: String) throws -> SendAnswer? {
        let frame = try JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any]
        return SendAnswer(frame: try XCTUnwrap(frame))
    }

    func testAWrittenMessageIsTaken() throws {
        for json in [
            #"{"t":"message","message":{"id":1,"nonce":"n1"}}"#,
            #"{"t":"note","with":"mat","note":{"id":1,"nonce":"n1"}}"#,
            #"{"t":"taken","nonce":"n1"}"#,
        ] {
            let answer = try read(json)
            XCTAssertEqual(answer?.nonce, "n1", json)
            XCTAssertEqual(answer?.taken, true, json)
        }
    }

    func testARefusedMessageIsNot() throws {
        let answer = try read(#"{"t":"error","code":"readonly","nonce":"n1"}"#)
        XCTAssertEqual(answer?.nonce, "n1")
        XCTAssertEqual(answer?.taken, false)
        XCTAssertEqual(answer?.later, false)
        XCTAssertEqual(try read(#"{"t":"error","code":"slow_down","nonce":"n1"}"#)?.later, true)
    }

    func testOtherFramesAnswerNothing() throws {
        XCTAssertNil(try read(#"{"t":"message","message":{"id":1}}"#))
        XCTAssertNil(try read(#"{"t":"error","code":"bad"}"#))
        XCTAssertNil(try read(#"{"t":"challenge","nonce":"n1"}"#))
    }

    func testTheConversationsSocketPassesTheAnswerOn() async {
        let suiteName = "gg.rooftop.tests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suiteName)!
        defer { defaults.removePersistentDomain(forName: suiteName) }
        let socket = HomeSocket(api: RooftopAPI(store: SessionStore(defaults: defaults, useKeychain: false)))
        var events = socket.events.makeAsyncIterator()
        _ = socket.handleFrame(Data(#"{"t":"error","code":"friends","nonce":"n1"}"#.utf8))
        guard case .sendAnswered(let answer)? = await events.next() else {
            return XCTFail("no answer event")
        }
        XCTAssertEqual(answer.nonce, "n1")
        XCTAssertFalse(answer.taken)
    }
}
