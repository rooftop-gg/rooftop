import XCTest
@testable import RooftopApp

final class ConversationPinsTests: XCTestCase {
    func testPinAndSearchAreSentAsTheServerReadsThem() {
        let pin = HomeSocket.pinDmMessage(with: "mat", noteID: 42, pin: true)
        XCTAssertEqual(pin["t"] as? String, "pin_dm")
        XCTAssertEqual(pin["with"] as? String, "mat")
        XCTAssertEqual(pin["id"] as? Int64, 42)
        XCTAssertEqual(pin["on"] as? Bool, true)
        let search = HomeSocket.searchDmMessage(with: "mat", query: "cafe")
        XCTAssertEqual(search["t"] as? String, "search_dm")
        XCTAssertEqual(search["q"] as? String, "cafe")
    }

    func testPinAndSearchAnswersAreRead() async {
        let suiteName = "gg.rooftop.tests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suiteName)!
        defer { defaults.removePersistentDomain(forName: suiteName) }
        let socket = HomeSocket(api: RooftopAPI(store: SessionStore(defaults: defaults, useKeychain: false)))
        var events = socket.events.makeAsyncIterator()

        _ = socket.handleFrame(Data(#"{"t":"dm_pinned","with":"mat","id":42,"on":false}"#.utf8))
        guard case .dmPinned(let with, let noteID, let pinned)? = await events.next() else {
            return XCTFail("no pin event")
        }
        XCTAssertEqual(with, "mat")
        XCTAssertEqual(noteID, 42)
        XCTAssertFalse(pinned)

        _ = socket.handleFrame(Data(#"{"t":"dm_search_results","with":"mat","q":"cafe","results":[{"id":7,"from":"mat","text":"cafe","at":1}]}"#.utf8))
        guard case .dmSearchResults(_, let query, let notes)? = await events.next() else {
            return XCTFail("no search event")
        }
        XCTAssertEqual(query, "cafe")
        XCTAssertEqual(notes.map(\.id), [7])
    }

    func testARoomSaysWhetherWeMayPin() throws {
        let raw = Data(#"[{"id":"a","name":"A","kind":"text","position":0,"caps":{"pinMessages":true,"edit":false}},{"id":"b","name":"B","kind":"text","position":1}]"#.utf8)
        let rooms = try JSONDecoder().decode([Channel].self, from: raw)
        XCTAssertEqual(rooms[0].caps?.pinMessages, true)
        XCTAssertNil(rooms[1].caps)
    }
}
