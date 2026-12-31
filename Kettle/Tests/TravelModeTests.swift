import Foundation
import Testing

// "hoverboard" stands for whatever a newer app may add.

private let hoverboard = TravelMode.other("hoverboard")

private func trip(_ who: String, _ mode: String, leftAt: Double = 1000, mine: Bool = false, status: String = "enRoute") -> String {
    #"{"travellerId":"u_\#(who)","traveller":"\#(who)","destinationName":"Home","mode":"\#(mode)","leftAt":\#(leftAt),"etaEarly":2000,"etaLate":2300,"window":"18:40–18:45","leftText":"left 18:00","status":"\#(status)","statusText":"On the way","updatedAt":1000,"mine":\#(mine)}"#
}
/// From some future app, with a status this build has never heard of.
private func unreadable(_ who: String, leftAt: Double = 1000, mine: Bool = false) -> String { trip(who, "cycle", leftAt: leftAt, mine: mine, status: "teleporting") }
private func answer(now: Double = 5000, _ trips: String...) throws -> TripsAnswer {
    try JSONDecoder().decode(TripsAnswer.self, from: Data(#"{"now":\#(now),"trips":[\#(trips.joined(separator: ","))]}"#.utf8))
}

@Suite("Modes, including ones this build doesn't know")
struct TravelModeTests {
    @Test("Each mode has its own name, symbol and spoken label, and is written as the Worker has it")
    func known() throws {
        #expect(TravelMode.allCases.map(\.rawValue) == ["drive", "walk", "cycle", "transit", "train"])
        for mode in TravelMode.allCases {
            #expect(TravelMode(rawValue: mode.rawValue) == mode && mode.isKnown)
            #expect(try JSONDecoder().decode([TravelMode].self, from: JSONEncoder().encode([mode])) == [mode])
        }
        #expect((TravelMode.cycle.label, TravelMode.cycle.symbol, TravelMode.cycle.spoken) == ("Cycle", "bicycle", "Cycling"))
    }

    @Test("An unknown one is neutral, never another mode, and is saved as it came", arguments: ["hoverboard", "Drive", ""])
    func unknown(name: String) throws {
        let mode = try JSONDecoder().decode([TravelMode].self, from: Data(#"["\#(name)"]"#.utf8))[0]
        #expect(mode == .other(name) && !mode.isKnown)
        #expect(!TravelMode.allCases.map(\.symbol).contains(mode.symbol))
        #expect(!TravelMode.allCases.map(\.label).contains(mode.label))
        #expect(!TravelMode.allCases.map(\.spoken).contains(mode.spoken))
        #expect(String(decoding: try JSONEncoder().encode([mode]), as: UTF8.self) == #"["\#(name)"]"#)
    }

    @Test("Live Activity pushes: the name, place and times are right whatever the mode")
    func pushes() throws {
        for (name, mode) in [("cycle", TravelMode.cycle), ("hoverboard", hoverboard)] {
            let json = #"{"travellerId":"u_sam","travellerName":"Sam","mode":"\#(name)","leftAt":1766253600}"#
            let attributes = try JSONDecoder().decode(KettleTripAttributes.self, from: Data(json.utf8))
            #expect(attributes == KettleTripAttributes(travellerId: "u_sam", travellerName: "Sam", mode: mode, leftAt: 1_766_253_600))
            let state = LiveTripState(destinationName: "Home", etaEarly: 1_766_256_000, etaLate: 1_766_256_900, state: .enRoute, statusText: "On the way", updatedAt: 1_766_253_600)
            func display(_ a: KettleTripAttributes) -> LiveTripDisplay { LiveTripDisplay(attributes: a, state: state, isStale: false, now: Date(timeIntervalSince1970: 1_766_253_600)) }
            var driving = attributes
            driving.mode = .drive
            #expect(display(attributes).title == display(driving).title && display(attributes).title.contains("Sam"))
            #expect(display(attributes).mainLine == display(driving).mainLine)
        }
        let mine = try JSONDecoder().decode(MyTripAttributes.self, from: Data(#"{"mode":"hoverboard","trip":1}"#.utf8))
        #expect(mine.mode == hoverboard)
    }

    @Test("A trip saved on this phone carries on, and is sent with the mode it had")
    func savedTrip() throws {
        var saved = ActiveTrip(destination: Destination(name: "Home", coordinate: Coordinate(latitude: 51.4, longitude: -0.9)), mode: hoverboard,
                               startedAt: 1000, eta: 4000, etaComputedAt: 1000, etaComputedFrom: Coordinate(latitude: 51.5, longitude: -0.9), sentWindow: nil)
        let read = try JSONDecoder().decode(ActiveTrip.self, from: JSONEncoder().encode(saved))
        #expect(read == saved && read.mode.rawValue == "hoverboard")
        // No time from Apple Maps for it: the last one stands.
        saved.recalculated(seconds: nil, from: saved.etaComputedFrom, now: 1200)
        #expect(saved.eta == 4000)
        #expect(ArrivalRules.etaMode(for: hoverboard) == hoverboard)
    }

    @Test("Saved places can suggest Cycle, and never one this phone doesn't know")
    func suggestions() {
        var choice = ModeChoice()
        choice.suggest(.cycle)
        #expect(choice.mode == .cycle)
        choice.suggest(hoverboard)
        #expect(choice.mode == .cycle && !choice.isChosen) // left as it was
        choice.choose(.walk)
        choice.suggest(.cycle)
        #expect(choice.mode == .walk)
    }
}

@Suite("Cycling")
struct CyclingTests {
    @Test("Only Apple's cycling time is used, near the door too")
    func ownTimes() {
        #expect(ArrivalRules.etaMode(for: .cycle) == .cycle)
        #expect(ArrivalRules.etaMode(for: .transit) == .walk && ArrivalRules.etaMode(for: .drive) == .drive)
        #expect(!ArrivalRules.etaConfirms(RouteAnswer.noRoute.seconds))
        #expect(!ArrivalRules.etaConfirms(RouteAnswer.unavailable.seconds))
    }

    @Test("Said before a trip starts: no route, or couldn't ask")
    func problems() {
        #expect(RouteAnswer.seconds(600).problem(for: .cycle) == nil)
        #expect(RouteAnswer.noRoute.problem(for: .cycle)?.contains("no cycling route") == true)
        #expect(RouteAnswer.noRoute.problem(for: .cycle)?.contains("Choose another way") == true)
        #expect(RouteAnswer.unavailable.problem(for: .cycle)?.contains("Check your connection") == true)
        for mode in TravelMode.allCases + [hoverboard] {
            for answer in [RouteAnswer.noRoute, .unavailable] { #expect(answer.problem(for: mode) != nil && answer.seconds == nil) }
        }
    }

    @Test("A refresh with no answer keeps the last arrival time; standing still is judged as for the others")
    func midTrip() {
        let end = Coordinate(latitude: 51.40, longitude: -0.9), far = Coordinate(latitude: 51.45, longitude: -0.9)
        var ride = ActiveTrip(destination: Destination(name: "Home", coordinate: end), mode: .cycle, startedAt: 0, eta: 1200,
                              etaComputedAt: 0, etaComputedFrom: far, sentWindow: nil)
        ride.recalculated(seconds: nil, from: far, now: 120)
        #expect(ride.eta == 1200)
        #expect(!TripRules.holdsWindow(ride, at: far, now: 29 * 60))
        #expect(TripRules.holdsWindow(ride, at: far, now: 30 * 60))
        #expect(TripRules.holdsWindow(ride, at: end, now: 5 * 60))
    }

    @Test("Sent as plain cycle, in the mode field alone")
    func sent() async throws {
        let worker = FakeWorker(body: #"{"trip":\#(trip("sam", "cycle", mine: true))}"#)
        let window = ArrivalWindow(etaEarly: 2000, etaLate: 2300)
        let shared = try await worker.api().sendTrip(.start(groupIds: ["h_1"]), destinationName: "Home", mode: .cycle, window: window)
        #expect(shared.mode == .cycle)
        let body = try JSONSerialization.jsonObject(with: await worker.last.httpBody!) as! [String: Any]
        #expect(Set(body.keys) == ["destinationName", "mode", "etaEarly", "etaLate", "start", "groupIds"])
        #expect(body["mode"] as? String == "cycle")
    }

    @Test("A Worker from before cycling: a clear reason, in place of its own")
    func olderWorker() async {
        func message(_ error: String) async -> String? {
            let worker = FakeWorker(status: 400, body: #"{"error":"\#(error)"}"#)
            do {
                _ = try await worker.api().sendTrip(.start(groupIds: ["h_1"]), destinationName: "Home", mode: .cycle, window: ArrivalWindow(etaEarly: 1, etaLate: 2))
                return nil
            } catch { return error.localizedDescription }
        }
        #expect(await message("mode must be one of drive, walk, transit, train") == "Cycle isn't available yet: the server needs an update first. Choose another way to travel.")
        #expect(await message("destinationName is required") == "destinationName is required")
    }
}

@Suite("A trip that can't be read")
struct UnreadableTripTests {
    @Test("Doesn't hide the others, and is known to be there")
    func others() throws {
        let list = try answer(trip("alex", "drive"), unreadable("kim"), trip("sam", "hoverboard"), "7", #"{"mode":"walk"}"#)
        #expect(list.trips.map(\.traveller) == ["alex", "sam"])
        #expect(list.trips.map(\.mode) == [.drive, hoverboard])
        #expect(list.unreadable == [UnreadableTrip(travellerId: "u_kim", leftAt: 1000, mine: false), UnreadableTrip(), UnreadableTrip()])
    }

    @Test("Someone else's never gets in the way of I've arrived or End trip")
    func finishing() throws {
        for how in [TripFinish.arrived, .ended] {
            let saved = SavedFinish(how: how, trip: 1000)
            #expect(saved.check(try answer(unreadable("kim"), trip("sam", "cycle", mine: true))) == .send)
            #expect(saved.check(try answer(trip("sam", "hoverboard", mine: true), unreadable("kim"))) == .send)
            #expect(saved.check(try answer(unreadable("kim"))) == .over) // mine really isn't there
        }
    }

    @Test("My own isn't taken for one that's over; the tap is still sent, naming that trip")
    func mine() throws {
        let saved = SavedFinish(how: .arrived, trip: 1000)
        #expect(saved.check(try answer(unreadable("sam", mine: true))) == .send)
        #expect(saved.check(try answer("{}")) == .send)
        #expect(saved.check(try answer(unreadable("sam", leftAt: 3000, mine: true))) == .over) // a later one has taken its place
    }

    @Test("Its Live Activity stays; one whose trip is really gone still ends")
    func activity() throws {
        let list = try answer(unreadable("kim"), trip("alex", "drive"))
        func decide(_ who: String, _ leftAt: Double = 1000) -> LiveActivityCleanup.Decision {
            LiveActivityCleanup.decide(KettleTripAttributes(travellerId: "u_\(who)", travellerName: who, mode: .cycle, leftAt: leftAt), trips: list.trips, unreadable: list.unreadable)
        }
        #expect(decide("kim") == .keep)
        #expect(decide("alex") == .keep)
        #expect(decide("sam") != .keep)
        #expect(decide("kim", 500) != .keep) // an earlier trip of theirs
    }

    @Test("A train trip on this phone carries on")
    func train() throws {
        let shared = try answer(trip("sam", "train", mine: true)).trips[0]
        let mine = TrainTrip(shared, finalLeg: nil)
        #expect(mine.update(from: [], unreadable: try answer(unreadable("sam", mine: true)).unreadable, loadedAt: 5000) == .keep)
        #expect(mine.update(from: [], unreadable: try answer(unreadable("kim")).unreadable, loadedAt: 5000) != .keep)
    }
}
