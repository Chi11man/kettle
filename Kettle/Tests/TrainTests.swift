import Foundation
import Testing

@Suite("Trains: stations, the picker's requests and following the Worker's trip")
struct TrainTests {
    let stations = [
        Station(crs: "ZMB", name: "Millbrook Road"), Station(crs: "ZEM", name: "Eastmere"),
        Station(crs: "ZKC", name: "King's Copse"), Station(crs: "ZNR", name: "North Millbrook"),
        Station(crs: "MIL", name: "Weston Junction"),
    ]

    @Test("Search: exact code, then names, then words; case and apostrophes don't matter")
    func search() {
        #expect(StationSearch.find("mil", in: stations).map(\.crs) == ["MIL", "ZMB", "ZNR"])
        #expect(StationSearch.find("kings", in: stations).map(\.crs) == ["ZKC"])
        #expect(StationSearch.find("ZEM", in: stations).map(\.name) == ["Eastmere"])
        #expect(StationSearch.find("  ", in: stations).isEmpty)
        #expect(StationSearch.find("mil", in: stations, limit: 1).count == 1)
    }

    let home = Destination(name: "Home", coordinate: Coordinate(latitude: 51.5, longitude: -0.5))
    func choice(leg: FinalLeg? = nil) -> TrainChoice {
        TrainChoice(serviceId: "X10002", runDate: "2026-01-05", from: stations[0], to: stations[1], finalLeg: leg)
    }
    func tripJSON(status: String = "enRoute", text: String = "On time", mine: Bool = true, leftAt: Int = 1000) -> String {
        """
        {"travellerId":"u_1","traveller":"Alex","destinationName":"Eastmere","mode":"train","leftAt":\(leftAt),
         "etaEarly":2800,"etaLate":2920,"window":"00:46–00:49","leftText":"left 00:16","status":"\(status)",
         "statusText":"\(text)","updatedAt":1000,"mine":\(mine)}
        """
    }
    func shared(_ json: String) throws -> SharedTrip { try JSONDecoder().decode(SharedTrip.self, from: Data(json.utf8)) }

    @Test("Starting sends the train, the stations and the buffer: no times, no coordinates")
    func start() async throws {
        let worker = FakeWorker(body: "{\"trip\":\(tripJSON())}")
        let leg = FinalLeg(place: home, mode: .walk, minutes: 10)
        _ = try await worker.api().startTrain(choice(leg: leg), groupIds: ["h_1", "h_2"])
        let request = await worker.last
        #expect(request.url?.path() == "/v2/groups/trip")
        let body = try #require(try JSONSerialization.jsonObject(with: request.httpBody ?? Data()) as? [String: Any])
        #expect(Set(body.keys) == ["destinationName", "mode", "train", "lastLegSeconds", "start", "groupIds"])
        #expect(body["groupIds"] as? [String] == ["h_1", "h_2"])
        #expect(body["destinationName"] as? String == "Home")
        #expect(body["lastLegSeconds"] as? Double == 600)
        let train = try #require(body["train"] as? [String: String])
        #expect(train == ["serviceId": "X10002", "runDate": "2026-01-05", "fromCrs": "ZMB", "toCrs": "ZEM"])
        #expect(choice().destinationName == "Eastmere") // without a final leg, the station
    }

    @Test func boardAndCallsDecode() async throws {
        let board = FakeWorker(body: """
        {"departures":[{"serviceId":"X1","runDate":"2026-01-05","destination":"Eastmere","scheduled":1000,"expected":1300,
          "platform":null,"cancelled":false,"statusText":"Exp 00:21"}]}
        """)
        let train = try #require(try await board.api().departures(from: "ZMB").first)
        #expect(train.isLate && train.platform == nil)
        #expect(await board.last.url?.absoluteString == "https://kettle.example/v2/trains/departures?from=ZMB")
        let calls = FakeWorker(body: """
        {"calls":[{"crs":"ZEM","name":"Eastmere","scheduled":2800,"expected":2800,"platform":"3","cancelled":false}]}
        """)
        #expect(try await calls.api().calls(of: train, from: "ZMB").map(\.name) == ["Eastmere"])
        #expect(await calls.last.url?.query() == "serviceId=X1&runDate=2026-01-05&from=ZMB")
    }

    @Test("The phone's copy follows the Worker, and finishes with it")
    func updates() throws {
        let trip = TrainTrip(try shared(tripJSON()), finalLeg: nil)
        #expect(trip.update(from: [try shared(tripJSON())], loadedAt: 1100) == .keep)
        guard case .changed(let late) = trip.update(from: [try shared(tripJSON(status: "late", text: "5 min late"))], loadedAt: 1100)
        else { Issue.record("expected a change"); return }
        #expect(late.isLate && late.statusText == "5 min late")
        #expect(trip.update(from: [try shared(tripJSON(status: "arrived", text: "Arrived 00:46"))], loadedAt: 1100)
            == .finished("Eastmere: Arrived 00:46"))
        #expect(trip.update(from: [try shared(tripJSON(status: "cancelled", text: "Train now ends at Weston Junction"))], loadedAt: 1100)
            == .finished("Trip to Eastmere ended: Train now ends at Weston Junction"))
        #expect(trip.update(from: [try shared(tripJSON(status: "cancelled", text: "Trip ended"))], loadedAt: 1100)
            == .finished("Trip to Eastmere ended"))
        #expect(trip.end.expiresAt == 2920 + 45 * 60)
        var extended = trip
        extended.extendedUntil = 9000
        guard case .changed(let kept) = extended.update(from: [try shared(tripJSON(status: "late", text: "Running late"))], loadedAt: 1100)
        else { Issue.record("expected a change"); return }
        #expect(kept.extendedUntil == 9000 && kept.end.expiresAt == 9000)
    }

    @Test("A missing trip only counts once the list is fresh and the Worker has had time to store it")
    func missing() throws {
        let trip = TrainTrip(try shared(tripJSON()), finalLeg: nil)
        #expect(trip.update(from: [], loadedAt: nil) == .keep)
        #expect(trip.update(from: [], loadedAt: 1060) == .keep)
        #expect(trip.update(from: [], loadedAt: 1200) == .finished("Trip to Eastmere finished"))
        #expect(trip.update(from: [try shared(tripJSON(mine: false))], loadedAt: 1200) != .keep) // someone else's
    }

    @Test("The front door counts only from about when the train gets in, and only with a final leg")
    func arrival() throws {
        let leg = FinalLeg(place: home, mode: .walk, minutes: 10)
        let trip = TrainTrip(try shared(tripJSON()), finalLeg: leg) // window from 2800: the train's in at 2200
        #expect(!trip.arrivalCounts(at: 1000))
        #expect(trip.arrivalCounts(at: 2100))
        #expect(!TrainTrip(try shared(tripJSON()), finalLeg: nil).arrivalCounts(at: 5000))
    }

    @Test("Location is as coarse as possible until near the end of the final leg")
    func precision() {
        let leg = FinalLeg(place: home, mode: .walk, minutes: 10)
        func fix(_ metres: Double) -> LocationFix {
            LocationFix(coordinate: Coordinate(latitude: 51.5 + metres / 111_195, longitude: -0.5), accuracy: 10, time: 0)
        }
        #expect(TripRules.precision(leg, at: fix(8000)) == .far)
        #expect(TripRules.precision(leg, at: fix(3000)) == .low)
        #expect(TripRules.precision(leg, at: fix(500)) == .approach)
        #expect(TripRules.precision(leg, at: fix(50)) == .doorstep)
    }

    @Test func aTrainTripSurvivesARelaunch() throws {
        let store = TrainTripStore(fileURL: FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID()).json"))
        let trip = TrainTrip(try shared(tripJSON()), finalLeg: FinalLeg(place: home, mode: .drive, minutes: 7))
        store.save(trip)
        #expect(store.load() == trip)
        store.clear()
        #expect(store.load() == nil)
    }
}
