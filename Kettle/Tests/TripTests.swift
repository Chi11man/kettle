import Foundation
import Testing

@Suite("Trips on the phone: when to recompute, send and arrive")
struct TripTests {
    let t0 = 1_766_253_600.0 // 18:00 London
    let home = Coordinate(latitude: 51.4500, longitude: -0.9700)

    /// About `metres` north of `point`.
    func north(of point: Coordinate, _ metres: Double) -> Coordinate {
        Coordinate(latitude: point.latitude + metres / 111_195, longitude: point.longitude)
    }

    func trip(eta: Double, from: Coordinate, computedAt: Double? = nil, mode: TravelMode = .drive) -> ActiveTrip {
        ActiveTrip(destination: Destination(name: "Home", coordinate: home), mode: mode, startedAt: t0,
                   eta: eta, etaComputedAt: computedAt ?? t0, etaComputedFrom: from, sentWindow: nil)
    }

    @Test func distancesAreInMetres() {
        #expect(abs(home.distance(to: north(of: home, 1000)) - 1000) < 2)
        #expect(home.distance(to: home) == 0)
    }

    @Test("Recompute at most every 2 minutes, and only after moving 200 m")
    func recomputeThrottle() {
        let start = north(of: home, 5000)
        let t = trip(eta: t0 + 1200, from: start)
        let moved = north(of: home, 4700)
        #expect(!TripRules.shouldRecompute(t, at: LocationFix(coordinate: moved, accuracy: 65, time: t0 + 60)))
        #expect(!TripRules.shouldRecompute(t, at: LocationFix(coordinate: north(of: home, 4900), accuracy: 65, time: t0 + 300)))
        #expect(TripRules.shouldRecompute(t, at: LocationFix(coordinate: moved, accuracy: 65, time: t0 + 120)))
    }

    @Test("Arrival: within 150 m, with an accurate enough fix")
    func arrival() {
        let t = trip(eta: t0 + 600, from: north(of: home, 3000))
        #expect(TripRules.hasArrived(t, at: LocationFix(coordinate: north(of: home, 120), accuracy: 30, time: t0)))
        #expect(!TripRules.hasArrived(t, at: LocationFix(coordinate: north(of: home, 200), accuracy: 30, time: t0)))
        // A coarse fix (Precise Location off, or a poor signal) can't end a trip.
        #expect(!TripRules.hasArrived(t, at: LocationFix(coordinate: home, accuracy: 1500, time: t0)))
        #expect(!TripRules.hasArrived(t, at: LocationFix(coordinate: home, accuracy: -1, time: t0)))
        #expect(TripRules.isApproaching(t, at: LocationFix(coordinate: north(of: home, 900), accuracy: 65, time: t0)))
        #expect(!TripRules.isApproaching(t, at: LocationFix(coordinate: north(of: home, 1100), accuracy: 65, time: t0)))
    }

    @Test("The window narrows on the way, and is sent only when it changes")
    func windowsAndSending() {
        let t = trip(eta: t0 + 40 * 60 + 30, from: home)
        let atStart = t.window(now: t0)
        #expect(atStart == TripMath.roadWindow(mode: .drive, eta: t0 + 40 * 60 + 30, remainingSeconds: 40 * 60 + 30))
        let later = t.window(now: t0 + 35 * 60)
        #expect(later.etaLate - later.etaEarly < atStart.etaLate - atStart.etaEarly)

        #expect(TripRules.needsSending(atStart, lastSent: nil))
        #expect(!TripRules.needsSending(atStart, lastSent: atStart))
        // The same ETA a few seconds later rounds to the same minutes: nothing to send.
        #expect(!TripRules.needsSending(t.window(now: t0 + 5), lastSent: atStart))
        #expect(TripRules.needsSending(later, lastSent: atStart))
    }

    @Test func theActiveTripSurvivesARelaunch() throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let store = ActiveTripStore(fileURL: folder.appendingPathComponent("active-trip.json"))
        #expect(store.load() == nil)
        var t = trip(eta: t0 + 900, from: north(of: home, 2000), mode: .walk)
        t.sentWindow = t.window(now: t0)
        store.save(t)
        #expect(store.load() == t)
        store.clear()
        #expect(store.load() == nil)
    }

    @Test func placeNamesAreCutToWhatTheWorkerAccepts() {
        #expect(DisplayName.shortened("  Home ") == "Home")
        let long = "Waitrose & Partners, High Street, Reading"
        #expect(DisplayName.shortened(long) == "Waitrose & Partners, High Stre")
        #expect(DisplayName.shortened("   ") == nil)
    }
}

@Suite("Trip calls to the Worker")
struct TripAPITests {
    let tripJSON = #"{"travellerId":"u_1","traveller":"Alex","destinationName":"Home","mode":"walk","leftAt":1766253600,"etaEarly":1766254500,"etaLate":1766254740,"window":"18:15–18:19","leftText":"left 18:00","status":"enRoute","statusText":"On the way","updatedAt":1766253600}"#

    @Test("Sending a trip sends the destination's name, the mode and two times: nothing else")
    func sendTrip() async throws {
        let worker = FakeWorker(body: #"{"trip":"# + tripJSON + "}")
        let trip = try await worker.api().sendTrip(destinationName: "Home", mode: .walk,
                                                   window: ArrivalWindow(etaEarly: 1_766_254_500, etaLate: 1_766_254_740))
        #expect(trip.window == "18:15–18:19")
        #expect(trip.status == .enRoute)
        let request = await worker.last
        #expect(request.url?.path() == "/v2/trip")
        #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer kt2_session")
        let body = try JSONSerialization.jsonObject(with: request.httpBody!) as! [String: Any]
        #expect(Set(body.keys) == ["destinationName", "mode", "etaEarly", "etaLate"])
        #expect(body["mode"] as? String == "walk")
        #expect(body["etaLate"] as? Double == 1_766_254_740)
    }

    @Test func theHouseholdsTripsAreListed() async throws {
        let cancelled = tripJSON.replacingOccurrences(of: #""status":"enRoute","statusText":"On the way""#,
                                                      with: #""status":"cancelled","statusText":"Cancelled","mine":false"#)
        let answer = try await FakeWorker(body: #"{"now":1766253700,"trips":["# + cancelled + "]}").api().trips()
        #expect(answer.trips.first?.status == .cancelled)
        #expect(answer.trips.first?.mine == false)
    }

    @Test func cancelAndArrive() async throws {
        let worker = FakeWorker(body: #"{"ok":true}"#)
        try await worker.api().cancelTrip()
        try await worker.api().arrived()
        let paths = await worker.requests.map { $0.url!.path() }
        #expect(paths == ["/v2/trip/cancel", "/v2/trip/arrived"])
        // Arriving when the Worker has no trip left (already finished) isn't an error.
        try await FakeWorker(status: 404, body: #"{"error":"No trip to finish"}"#).api().arrived()
    }
}
