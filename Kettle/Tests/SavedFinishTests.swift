import Foundation
import Testing

@Suite("I've arrived / End trip with no connection")
struct SavedFinishTests {
    let saved = SavedFinish(how: .arrived, trip: 10_000)
    /// Expires 45 minutes after its window: 14 700.
    let end = TripEnd(capAt: 50_000, etaLate: 12_000, extendedUntil: nil)

    func answer(now: Double = 11_000, _ trips: (leftAt: Double, status: String, mine: Bool)...) throws -> TripsAnswer {
        let list = trips.map {
            """
            {"travellerId":"u_alex","traveller":"Alex","destinationName":"Library","mode":"walk","leftAt":\(Int($0.leftAt)),
             "etaEarly":11900,"etaLate":12000,"window":null,"leftText":"","status":"\($0.status)","statusText":"",
             "updatedAt":10000,"mine":\($0.mine)}
            """
        }
        return try JSONDecoder().decode(TripsAnswer.self, from: Data(#"{"now":\#(Int(now)),"trips":[\#(list.joined(separator: ","))]}"#.utf8))
    }

    @Test("Sent while the trip it was tapped for is under way, late or not", arguments: ["enRoute", "late"])
    func sends(status: String) throws {
        #expect(saved.check(try answer((10_000, status, true))) == .send)
    }

    @Test("Dropped if a later trip has taken its place, however new either is")
    func neverALaterTrip() throws {
        #expect(saved.check(try answer((10_500, "enRoute", true))) == .over)
        #expect(saved.check(try answer(now: 10_030, (10_020, "enRoute", true))) == .over)
        #expect(!saved.applies(to: 10_500, end: end, now: 11_000))
    }

    @Test("Dropped once that trip has ended", arguments: ["arrived", "cancelled"])
    func ended(status: String) throws {
        #expect(saved.check(try answer((10_000, status, true))) == .over)
    }

    @Test("Dropped if the Worker no longer has the trip, but not in the first two minutes, when it may not show yet")
    func gone() throws {
        #expect(saved.check(try answer()) == .over)
        #expect(saved.check(try answer(now: 10_060)) == .wait)
        #expect(saved.check(try answer(now: 10_060, (9_000, "arrived", true))) == .wait) // the trip before
    }

    @Test("Someone else's trip is never mistaken for it")
    func others() throws {
        #expect(saved.check(try answer((10_000, "enRoute", false))) == .over)
    }

    @Test("Only for the current trip, and only until it expires")
    func expiry() {
        #expect(saved.applies(to: 10_000, end: end, now: 14_699))
        #expect(!saved.applies(to: 10_000, end: end, now: 14_700))
        #expect(!saved.applies(to: nil, end: nil, now: 11_000))
    }

    @Test("Kept in the trip's own file: survives a relaunch, and goes when the trip does")
    func stored() throws {
        let store = ActiveTripStore(fileURL: FileManager.default.temporaryDirectory.appendingPathComponent("trip-\(UUID()).json"))
        let library = Destination(name: "Library", coordinate: Coordinate(latitude: 51.45, longitude: -0.97))
        var trip = ActiveTrip(destination: library, mode: .walk, startedAt: 10_000, eta: 11_950, etaComputedAt: 10_000,
                              etaComputedFrom: library.coordinate, sentWindow: nil)
        store.save(trip) // as written by versions before this
        #expect(store.load() != nil && store.load()?.savedFinish == nil)
        trip.savedFinish = saved
        store.save(trip)
        #expect(store.load()?.savedFinish == saved)
        store.clear()
        #expect(store.load() == nil)
    }

    @Test("A train trip keeps it when the Worker's times change")
    func train() throws {
        let shared = try #require(try answer((10_000, "enRoute", true)).trips.first)
        var trip = TrainTrip(shared, finalLeg: nil)
        trip.savedFinish = saved
        trip.statusText = "Exp 18:37"
        guard case .changed(let latest) = trip.update(from: [shared], loadedAt: 11_000) else {
            Issue.record("expected a change")
            return
        }
        #expect(latest.savedFinish == saved)
    }

    @Test("No connection and server trouble are tried again; a refusal isn't")
    func retried() {
        #expect(PushRetry.isWorthRetrying(APIError.unreachable))
        #expect(PushRetry.isWorthRetrying(APIError.refused(status: 503, message: "", reason: nil)))
        #expect(!PushRetry.isWorthRetrying(APIError.refused(status: 400, message: "", reason: nil)))
    }

    @Test("Promises to send by itself only when the app will be running")
    func words() {
        #expect(SavedFinish.explanation(.arrived, whileAsleep: true)
            == "Couldn't tell the others you've arrived. Can't connect right now. It will be sent when there's a connection.")
        #expect(SavedFinish.explanation(.ended, whileAsleep: false)
            == "Couldn't end the trip. Can't connect right now. It will be sent when there's a connection and \(Config.appName) is open.")
    }
}
