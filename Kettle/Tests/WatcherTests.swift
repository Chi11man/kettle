import Foundation
import Testing

@Suite("Who has been sent the trip, as the traveller sees it")
struct WatcherTests {
    let sam = Member(id: "u_sam", displayName: "Sam"), kim = Member(id: "u_kim", displayName: "Kim"), lee = Member(id: "u_lee", displayName: "Lee")
    func list(_ others: [Member], _ sentTo: [SentTo]) -> [Watcher] { Watcher.list(others: others, sentTo: sentTo) }
    func sent(_ m: Member) -> SentTo { SentTo(id: m.id, sent: true, reason: nil) }
    func failed(_ m: Member, _ why: String) -> SentTo { SentTo(id: m.id, sent: false, reason: why) }

    @Test("A missing status is Sending…, never Couldn't reach; looked for again for 30 seconds")
    func progress() {
        #expect(list([sam], []).map(\.text) == ["Sending to Sam…"])
        #expect(list([sam], [sent(sam)]).map(\.text) == ["Sent to Sam"])
        #expect(list([sam, kim], [sent(sam)]).map(\.status) == [.sent, .sending])
        #expect(Watcher.rechecks.reduce(0, +) == 30)
    }

    @Test("A late or stale answer never takes back a sent, or anyone's status by leaving them out")
    func merging() {
        #expect(SentTo.merged([], with: [sent(sam)]) == [sent(sam)])
        #expect(SentTo.merged([sent(sam)], with: []) == [sent(sam)])
        #expect(SentTo.merged([sent(sam)], with: [failed(sam, "noDevice")]) == [sent(sam)])
        #expect(SentTo.merged([failed(sam, "refused")], with: [sent(sam)]) == [sent(sam)])
        #expect(SentTo.merged([sent(sam)], with: [failed(kim, "off")]) == [sent(sam), failed(kim, "off")])
    }

    @Test("Someone who joined after Go isn't listed; an older Worker doesn't say who it's for, so everyone is")
    func newcomers() {
        #expect(Watcher.list(others: [sam, kim], audience: ["u_sam"], sentTo: [sent(sam)]).map(\.text) == ["Sent to Sam"])
        #expect(Watcher.list(others: [sam], audience: ["u_sam", "u_kim"], sentTo: [sent(sam), sent(kim)]).map(\.name) == ["Sam"]) // Kim has left
        #expect(Watcher.list(others: [sam, kim], audience: [], sentTo: []).isEmpty)
        #expect(Watcher.list(others: [sam, kim], audience: nil, sentTo: []).count == 2)
    }

    @Test("Why not", arguments: [("noDevice", "app not set up on their phone"), ("off", "notifications off"),
                                 ("refused", "Apple didn't accept it"), ("unavailable", "sending isn't set up on the server")])
    func reasons(reason: String, words: String) {
        #expect(list([sam], [failed(sam, reason)]).map(\.text) == ["Couldn't reach Sam: \(words)"])
    }

    @Test("The Live Activity's one line, which never claims more than sent")
    func line() {
        #expect(Watcher.line([]) == nil)
        #expect(Watcher.line(list([sam, kim], [sent(sam)])) == "Sending…")
        #expect(Watcher.line(list([sam, kim], [sent(sam), sent(kim)])) == "Sent to Sam and Kim")
        #expect(Watcher.line(list([sam, kim, lee], [sent(sam), sent(kim), sent(lee)])) == "Sent to 3 people")
        #expect(Watcher.line(list([sam, kim], [sent(sam), failed(kim, "off")])) == "Couldn't reach Kim")
    }

    @Test("Decodes from the Worker's own-trip entry; absent for others and until known")
    func decodes() throws {
        let json = #"{"id":"u_sam","sent":false,"reason":"noDevice"}"#
        #expect(try JSONDecoder().decode(SentTo.self, from: Data(json.utf8)) == failed(sam, "noDevice"))
    }
}
