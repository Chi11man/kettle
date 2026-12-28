import Foundation
import Testing

@Suite("Who has been sent the trip, as the traveller sees it")
struct WatcherTests {
    let sam = Member(id: "u_sam", displayName: "Sam"), kim = Member(id: "u_kim", displayName: "Kim"), lee = Member(id: "u_lee", displayName: "Lee")
    func list(_ others: [Member], _ sentTo: [SentTo]?, after seconds: Double = 5) -> [Watcher] {
        Watcher.list(others: others, sentTo: sentTo, startedAt: 1000, now: 1000 + seconds)
    }
    func sent(_ m: Member) -> SentTo { SentTo(id: m.id, sent: true, reason: nil) }
    func failed(_ m: Member, _ why: String) -> SentTo { SentTo(id: m.id, sent: false, reason: why) }

    @Test("Sending, then sent; never still sending after a minute")
    func progress() {
        #expect(list([sam], nil).map(\.text) == ["Sending to Sam…"])
        #expect(list([sam], [sent(sam)]).map(\.text) == ["Sent to Sam"])
        #expect(list([sam], nil, after: 61).map(\.text) == ["Couldn't reach Sam: no answer from the server yet"])
    }

    @Test("Why not", arguments: [("noDevice", "no phone registered"), ("off", "notifications off"),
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
