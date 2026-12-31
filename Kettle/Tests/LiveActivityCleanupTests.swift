import Foundation
import Testing

@Suite("Live Activities whose trip already finished are tidied up when the app has fresh trips")
struct LiveActivityCleanupTests {
    let leftAt = 1_766_253_600.0
    var sams: KettleTripAttributes { KettleTripAttributes(travellerId: "u_sam", travellerName: "Sam", mode: .drive, leftAt: leftAt) }

    func trip(_ status: String, traveller: String = "u_sam", leftAt: Double? = nil, statusText: String = "On the way") throws -> SharedTrip {
        let json = """
        {"travellerId":"\(traveller)","traveller":"Sam","destinationName":"Home","mode":"drive","leftAt":\(leftAt ?? self.leftAt),
         "etaEarly":\(self.leftAt + 2400),"etaLate":\(self.leftAt + 3300),"window":"18:40–18:55","leftText":"left 18:00",
         "status":"\(status)","statusText":"\(statusText)","updatedAt":\(self.leftAt + 600)}
        """
        return try JSONDecoder().decode(SharedTrip.self, from: Data(json.utf8))
    }

    @Test func aTripUnderWayKeepsItsActivity() throws {
        #expect(LiveActivityCleanup.decide(sams, trips: [try trip("enRoute")]) == .keep)
        #expect(LiveActivityCleanup.decide(sams, trips: [try trip("late", statusText: "Running late")]) == .keep)
    }

    @Test("Arrived: ends showing the arrival, and stays 5 minutes")
    func arrived() throws {
        guard case .end(let state, let after) = LiveActivityCleanup.decide(sams, trips: [try trip("arrived", statusText: "Arrived 18:38")])
        else { Issue.record("expected an end"); return }
        #expect(state.state == .arrived)
        #expect(state.statusText == "Arrived 18:38")
        #expect(state.etaEarly == leftAt + 2400)
        #expect(after == 300)
    }

    @Test("Cancelled, gone, or replaced by a newer trip: ends at once")
    func endsAtOnce() throws {
        for trips in [[try trip("cancelled", statusText: "Cancelled")], [], [try trip("enRoute", leftAt: leftAt + 3600)]] {
            guard case .end(let state, let after) = LiveActivityCleanup.decide(sams, trips: trips)
            else { Issue.record("expected an end for \(trips)"); continue }
            #expect(state.state == .cancelled)
            #expect(after == nil)
        }
    }

    @Test func someoneElsesTripDoesntCount() throws {
        guard case .end = LiveActivityCleanup.decide(sams, trips: [try trip("enRoute", traveller: "u_kim")])
        else { Issue.record("expected an end"); return }
    }

    @Test("A test activity matches no trip: it stays 10 minutes, then goes")
    func testActivity() {
        let test = KettleTripAttributes(travellerId: "test", travellerName: "Sam", mode: .walk, leftAt: leftAt)
        #expect(LiveActivityCleanup.decide(test, trips: [], now: Date(timeIntervalSince1970: leftAt + 60)) == .keep)
        guard case .end(_, let after) = LiveActivityCleanup.decide(test, trips: [], now: Date(timeIntervalSince1970: leftAt + 600))
        else { Issue.record("expected an end"); return }
        #expect(after == nil)
    }

    @Test("A new trip clears the same person's earlier one, never a newer one or someone else's")
    func replaced() {
        func activity(_ who: String, _ leftAt: Double) -> KettleTripAttributes {
            KettleTripAttributes(travellerId: who, travellerName: "Sam", mode: .train, leftAt: leftAt)
        }
        #expect(LiveActivityCleanup.isReplaced(activity("u_sam", 1000), by: activity("u_sam", 2000)))
        #expect(!LiveActivityCleanup.isReplaced(activity("u_sam", 2000), by: activity("u_sam", 1000)))
        #expect(!LiveActivityCleanup.isReplaced(activity("u_sam", 1000), by: activity("u_sam", 1000)))
        #expect(!LiveActivityCleanup.isReplaced(activity("u_kim", 1000), by: activity("u_sam", 2000)))
    }

    @Test("The same trip twice on one phone: the second goes, but never a test or anyone else's")
    func duplicate() {
        func activity(_ who: String, _ leftAt: Double) -> KettleTripAttributes {
            KettleTripAttributes(travellerId: who, travellerName: "Sam", mode: .drive, leftAt: leftAt)
        }
        #expect(LiveActivityCleanup.isDuplicate(activity("u_sam", 1000), of: activity("u_sam", 1000)))
        #expect(!LiveActivityCleanup.isDuplicate(activity("u_sam", 2000), of: activity("u_sam", 1000)))
        #expect(!LiveActivityCleanup.isDuplicate(activity("u_kim", 1000), of: activity("u_sam", 1000)))
        #expect(!LiveActivityCleanup.isDuplicate(activity("test", 1000), of: activity("test", 1000)))
    }
}
