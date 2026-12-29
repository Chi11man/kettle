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
                   eta: eta, etaComputedAt: computedAt ?? t0, etaComputedFrom: from)
    }

    @Test func distancesAreInMetres() {
        #expect(abs(home.distance(to: north(of: home, 1000)) - 1000) < 2)
        #expect(home.distance(to: home) == 0)
    }

    @Test("Recalculates within 2 minutes, moving or not")
    func recomputeInterval() {
        let t = trip(eta: t0 + 1200, from: north(of: home, 5000))
        #expect(!TripRules.shouldRecompute(t, now: t0 + 60))
        #expect(TripRules.shouldRecompute(t, now: t0 + 100))
        #expect(TripRules.recomputeInterval + TripRules.tick <= 120)
    }

    /// Recalculates every 2 minutes from `minutes.lowerBound`, always `seconds` away, standing `metres` from home.
    func standing(_ metres: Double, seconds: Double, minutes: ClosedRange<Int>, _ t: ActiveTrip) -> ActiveTrip {
        var t = t
        for m in stride(from: minutes.lowerBound, through: minutes.upperBound, by: 2) {
            t.recalculated(seconds: seconds, from: north(of: home, metres), now: t0 + Double(m) * 60)
        }
        return t
    }

    @Test("Stuck in traffic: the ETA slips while the phone stands still")
    func trafficMovesTheWindow() {
        let t = trip(eta: t0 + 1200, from: north(of: home, 5000))
        let later = standing(5000, seconds: 1200, minutes: 2...20, t)
        #expect(later.eta == t0 + 20 * 60 + 1200)
        #expect(later.window(now: t0 + 1200) != t.window(now: t0))
    }

    @Test("Missed arrival: near the destination the window stops sliding, so it can pass and the trip can end")
    func missedArrivalStillEnds() {
        var t = trip(eta: t0 + 600, from: north(of: home, 5000))
        t.leftAt = t0
        t.recalculated(seconds: 90, from: north(of: home, 150), now: t0 + 600) // parked round the corner
        t = standing(150, seconds: 90, minutes: 12...50, t)
        t.sentWindow = t.window(now: t0 + 50 * 60)
        #expect(t.eta < t0 + 16 * 60)
        #expect(t.end.expiresAt < t0 + 70 * 60)
        // A sooner answer still counts, and moving on starts it again.
        t.recalculated(seconds: 300, from: north(of: home, 3000), now: t0 + 52 * 60)
        #expect(t.eta == t0 + 57 * 60)
    }

    @Test("Standing still half an hour anywhere stops it sliding too")
    func forgottenTrip() {
        let t = standing(5000, seconds: 1200, minutes: 2...120, trip(eta: t0 + 1200, from: north(of: home, 5000)))
        #expect(t.eta < t0 + 30 * 60 + 1200)
    }

    @Test("No answer from MapKit keeps the ETA")
    func noAnswer() {
        var t = trip(eta: t0 + 1200, from: north(of: home, 5000))
        t.recalculated(seconds: nil, from: north(of: home, 4000), now: t0 + 120)
        #expect(t.eta == t0 + 1200 && t.etaComputedAt == t0 + 120)
    }

    @Test("GHOST: yesterday's trip is over by the clock, whatever is saved on the phone")
    func hardEnd() {
        var t = trip(eta: t0 + 1200, from: home)
        t.leftAt = t0
        t.sentWindow = ArrivalWindow(etaEarly: t0 + 1080, etaLate: t0 + 1500)
        #expect(t.end.expiresAt == t0 + 1500 + 45 * 60)
        t.sentWindow = ArrivalWindow(etaEarly: t0 + 5 * 3600, etaLate: t0 + 5 * 3600 + 600)
        #expect(t.end.expiresAt == t0 + 4 * 3600)
    }

    @Test("A 5-hour drive gets twice that plus an hour, fixed at the start")
    func longDrive() {
        var t = trip(eta: t0 + 5 * 3600, from: north(of: home, 400_000))
        t.started(leftAt: t0, window: ArrivalWindow(etaEarly: t0 + 290 * 60, etaLate: t0 + 310 * 60))
        #expect(t.end.capAt == t0 + 11 * 3600)
        t.sentWindow = ArrivalWindow(etaEarly: t0 + 8 * 3600, etaLate: t0 + 8 * 3600 + 600)
        #expect(t.end.capAt == t0 + 11 * 3600 && t.end.expiresAt == t0 + 8 * 3600 + 600 + 45 * 60)
    }

    @Test("Yes, still going: the journey time left plus 45 minutes, up to the cap, and asked again when due there")
    func stillGoing() {
        let cap = t0 + 4 * 3600, late = t0 + 1500
        var end = TripEnd(capAt: cap, etaLate: late, extendedUntil: nil)
        #expect(end.askAt == late && !end.isAsking(now: late - 1) && end.isAsking(now: late))
        let until = end.extended(now: late + 60, remaining: 1200)
        #expect(until == late + 60 + 1200 + 45 * 60)
        end = TripEnd(capAt: cap, etaLate: late, extendedUntil: until)
        #expect(end.expiresAt == until)
        #expect(end.askAt == late + 60 + 1200 && !end.isAsking(now: late + 120))
        // No journey left, or asked early: it never ends sooner than it would have.
        #expect(end.extended(now: late + 120, remaining: 0) == until)
        // At the cap there's nothing more to offer.
        #expect(end.extended(now: late + 60, remaining: 9 * 3600) == cap)
        let capped = TripEnd(capAt: cap, etaLate: late, extendedUntil: cap)
        #expect(!capped.canExtend && !capped.isAsking(now: cap - 1))
    }

    @Test("At the cap the question doesn't offer Yes, still going, and an old question's button says why not")
    func atTheCap() {
        let cap = t0 + 4 * 3600
        let open = TripEnd(capAt: cap, etaLate: t0 + 1500, extendedUntil: nil)
        let capped = TripEnd(capAt: cap, etaLate: t0 + 1500, extendedUntil: cap)
        #expect(StillHeading.buttons(category: StillHeading.category(canExtend: open.canExtend)) == [.stillGoing, .arrived, .end])
        #expect(StillHeading.buttons(category: StillHeading.category(canExtend: capped.canExtend)) == [.arrived, .end])
        #expect(StillHeading.buttons(category: "something-else") == nil)
        #expect(capped.askAt == cap - 45 * 60) // still asked, so it can be ended
        #expect(!open.isAtLimit(now: t0 + 1600) && open.isAtLimit(now: cap))
        #expect(capped.isAtLimit(now: cap - 3600))
        #expect(StillHeading.limitReached == "This trip has reached its limit. Start a new one with Go.")
    }

    @Test("Extending leaves the standing-still rules alone")
    func extendingKeepsTheHold() {
        var t = trip(eta: t0 + 600, from: north(of: home, 150))
        t.recalculated(seconds: 90, from: north(of: home, 150), now: t0 + 600)
        let held = t.eta
        t.extendedUntil = t0 + 2 * 3600
        t.recalculated(seconds: 90, from: north(of: home, 150), now: t0 + 3600)
        #expect(t.eta == held)
    }

    @Test("A trip saved by an older version still loads, and has a hard end")
    func olderSavedTrip() throws {
        let json = #"{"destination":{"name":"Home","coordinate":{"latitude":51.45,"longitude":-0.97}},"mode":"drive","startedAt":1766253600,"eta":1766254800,"etaComputedAt":1766253600,"etaComputedFrom":{"latitude":51.5,"longitude":-0.97}}"#
        let old = try JSONDecoder().decode(ActiveTrip.self, from: Data(json.utf8))
        #expect(old.leftAt == nil && old.id == t0)
        #expect(old.end.expiresAt <= t0 + 4 * 3600)
    }

    @Test("The question at the late end of the window")
    func stillHeading() {
        #expect(StillHeading.question(place: "Mum's") == "Still heading to Mum's? Tap to end the trip.")
        #expect(StillHeading.question(place: "Home") == "Still heading home? Tap to end the trip.")
        #expect(StillHeading.delay(until: t0 + 300, now: t0) == 300)
        #expect(StillHeading.delay(until: t0, now: t0) == nil)
    }

    @Test("Location works harder only near the destination")
    func precision() {
        let walk = trip(eta: t0 + 600, from: north(of: home, 3000), mode: .walk)
        let fix = { (metres: Double) in LocationFix(coordinate: north(of: home, metres), accuracy: 65, time: t0) }
        #expect(TripRules.precision(walk, at: fix(1100)) == .low)
        #expect(TripRules.precision(walk, at: fix(900)) == .approach)
        #expect(TripRules.precision(walk, at: fix(90)) == .approach)
        #expect(TripRules.precision(walk, at: fix(80)) == .doorstep) // twice the 40 m walking radius
        let drive = trip(eta: t0 + 600, from: north(of: home, 3000), mode: .drive)
        #expect(TripRules.precision(drive, at: fix(150)) == .doorstep)
    }

    @Test("The window narrows on the way, and is sent only when it changes")
    func windowsAndSending() {
        let t = trip(eta: t0 + 40 * 60 + 30, from: home)
        let atStart = t.window(now: t0)
        #expect(atStart == TripMath.roadWindow(mode: .drive, eta: t0 + 40 * 60 + 30, remainingSeconds: 40 * 60 + 30))
        let later = t.window(now: t0 + 35 * 60)
        #expect(later.etaLate - later.etaEarly < atStart.etaLate - atStart.etaEarly)

        #expect(TripRules.needsSending(atStart, for: t, now: t0))
        var sent = t
        sent.started(leftAt: t0, window: atStart)
        #expect(!TripRules.needsSending(atStart, for: sent, now: t0))
        // The same ETA a few seconds later rounds to the same minutes: nothing to send.
        #expect(!TripRules.needsSending(t.window(now: t0 + 5), for: sent, now: t0 + 5))
        #expect(TripRules.needsSending(later, for: sent, now: t0 + 60))
    }

    @Test("Still here: the same window again, once the Worker has accepted nothing for 10 minutes")
    func stillHere() {
        var t = trip(eta: t0 + 1200, from: north(of: home, 5000))
        let window = t.window(now: t0)
        t.started(leftAt: t0, window: window)
        #expect(!TripRules.needsSending(window, for: t, now: t0 + 599))
        #expect(TripRules.needsSending(window, for: t, now: t0 + 600))
        t.acceptedAt = t0 + 600
        #expect(!TripRules.needsSending(window, for: t, now: t0 + 700))
        t.acceptedAt = nil // a trip saved by an older version
        #expect(TripRules.needsSending(window, for: t, now: t0 + 60))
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
        let trip = try await worker.api().sendTrip(.update(leftAt: 1_766_253_600), destinationName: "Home", mode: .walk,
                                                   window: ArrivalWindow(etaEarly: 1_766_254_500, etaLate: 1_766_254_740))
        #expect(trip.window == "18:15–18:19")
        #expect(trip.status == .enRoute)
        let request = await worker.last
        #expect(request.url?.path() == "/v2/groups/trip")
        #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer kt2_session")
        let body = try JSONSerialization.jsonObject(with: request.httpBody!) as! [String: Any]
        #expect(Set(body.keys) == ["destinationName", "mode", "etaEarly", "etaLate", "leftAt"])
        #expect(body["leftAt"] as? Double == 1_766_253_600)
        #expect(body["mode"] as? String == "walk")
        #expect(body["etaLate"] as? Double == 1_766_254_740)
    }

    @Test("The answer to Go says who has been sent the trip")
    func sentToInAnswer() async throws {
        let json = String(tripJSON.dropLast()) + #","sentTo":[{"id":"u_sam","sent":true}]}"#
        let worker = FakeWorker(body: #"{"trip":"# + json + "}")
        let trip = try await worker.api().sendTrip(.start(groupIds: ["h_1"]), destinationName: "Home", mode: .walk,
                                                   window: ArrivalWindow(etaEarly: 1_766_254_500, etaLate: 1_766_254_740))
        #expect(trip.sentTo == [SentTo(id: "u_sam", sent: true, reason: nil)])
    }

    @Test("Only Go starts a trip, and an update to one that's over is refused")
    func startAndEnded() async throws {
        let window = ArrivalWindow(etaEarly: 1_766_254_500, etaLate: 1_766_254_740)
        let worker = FakeWorker(body: #"{"trip":"# + tripJSON + "}")
        #expect(try await worker.api().sendTrip(.start(groupIds: ["h_1"]), destinationName: "Home", mode: .walk, window: window).leftAt == 1_766_253_600)
        let body = try JSONSerialization.jsonObject(with: await worker.last.httpBody!) as! [String: Any]
        #expect(body["start"] as? Bool == true && body["leftAt"] == nil)
        #expect(body["groupIds"] as? [String] == ["h_1"]) // an update never has them: see sendTrip()
        await #expect(throws: APIError.tripEnded) {
            _ = try await FakeWorker(status: 410, body: #"{"error":"That trip has ended."}"#).api()
                .sendTrip(.update(leftAt: 1), destinationName: "Home", mode: .walk, window: window)
        }
    }

    @Test func extending() async throws {
        let worker = FakeWorker(body: #"{"ok":true}"#)
        try await worker.api().extendTrip(leftAt: 1_766_253_600, until: 1_766_260_000)
        let request = await worker.last
        #expect(request.url?.path() == "/v2/trip/extend")
        let body = try JSONSerialization.jsonObject(with: request.httpBody!) as! [String: Double]
        #expect(body == ["leftAt": 1_766_253_600, "until": 1_766_260_000])
    }

    @Test func sharedTripsAreListed() async throws {
        let cancelled = tripJSON.replacingOccurrences(of: #""status":"enRoute","statusText":"On the way""#,
                                                      with: #""status":"cancelled","statusText":"Cancelled","mine":false"#)
        let answer = try await FakeWorker(body: #"{"now":1766253700,"trips":["# + cancelled + "]}").api().trips()
        #expect(answer.trips.first?.status == .cancelled)
        #expect(answer.trips.first?.mine == false)
    }

    @Test func cancelAndArrive() async throws {
        let worker = FakeWorker(body: #"{"ok":true}"#)
        try await worker.api().cancelTrip(leftAt: 1_766_253_600)
        try await worker.api().arrived(leftAt: 1_766_253_600)
        for request in await worker.requests { // each names its trip, so the Worker never ends another
            #expect(try JSONSerialization.jsonObject(with: request.httpBody!) as? [String: Double] == ["leftAt": 1_766_253_600])
        }
        let paths = await worker.requests.map { $0.url!.path() }
        #expect(paths == ["/v2/trip/cancel", "/v2/trip/arrived"])
        // Arriving when the Worker has no trip left (already finished) isn't an error.
        try await FakeWorker(status: 404, body: #"{"error":"No trip to finish"}"#).api().arrived(leftAt: 1)
    }
}
