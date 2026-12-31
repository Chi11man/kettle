import Foundation

// Trains, as the Worker's /v2/trains endpoints give them. The phone never talks to Realtime Trains itself, and
// sends only station codes and the train's id: no location.

struct Station: Codable, Hashable, Sendable, Identifiable {
    let crs: String
    let name: String
    var id: String { crs }
}

/// A train on the station's departure board.
struct TrainDeparture: Decodable, Hashable, Sendable, Identifiable {
    let serviceId: String
    let runDate: String
    let destination: String
    let scheduled: Double
    let expected: Double
    let platform: String?
    let cancelled: Bool
    /// "On time", "Exp 18:37", "Cancelled".
    let statusText: String
    var id: String { "\(serviceId):\(runDate)" }
    var isLate: Bool { expected - scheduled >= 60 }
}

/// A stop after the boarding station.
struct CallingPoint: Decodable, Hashable, Sendable, Identifiable {
    let crs: String
    let name: String
    let scheduled: Double
    let expected: Double
    let platform: String?
    let cancelled: Bool
    var id: String { "\(crs):\(scheduled)" }
}

enum StationSearch {
    /// Stations matching what's typed: an exact code first, then names starting with it, then words starting
    /// with it, then anything containing it.
    static func find(_ query: String, in stations: [Station], limit: Int = 40) -> [Station] {
        let text = fold(query)
        guard !text.isEmpty else { return [] }
        var ranked: [(rank: Int, station: Station)] = []
        for station in stations {
            let name = fold(station.name)
            let rank: Int
            if station.crs.lowercased() == text { rank = 0 }
            else if name.hasPrefix(text) { rank = 1 }
            else if name.contains(" " + text) { rank = 2 }
            else if name.contains(text) { rank = 3 }
            else { continue }
            ranked.append((rank, station))
        }
        return ranked.sorted { ($0.rank, $0.station.name) < ($1.rank, $1.station.name) }.prefix(limit).map(\.station)
    }

    /// Case, accents and punctuation don't matter: "kings" finds "King's".
    private static func fold(_ text: String) -> String {
        text.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: Locale(identifier: "en_GB"))
            .replacingOccurrences(of: "'", with: "").replacingOccurrences(of: "\u{2019}", with: "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
    }
}

/// The station list, kept on the phone: it hardly ever changes.
struct StationStore: Sendable {
    struct Saved: Codable { let at: Double; let stations: [Station] }
    static let maxAge: Double = 30 * 24 * 3600
    let fileURL: URL

    static var onThisPhone: StationStore {
        StationStore(fileURL: FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("stations.json"))
    }

    func load() -> Saved? {
        guard let data = try? Data(contentsOf: fileURL) else { return nil }
        return try? JSONDecoder().decode(Saved.self, from: data)
    }

    func save(_ stations: [Station], now: Double) {
        try? JSONEncoder().encode(Saved(at: now, stations: stations)).write(to: fileURL, options: .atomic)
    }
}

/// The optional final leg: from the station to a saved place, as a fixed buffer.
struct FinalLeg: Codable, Hashable, Sendable {
    static let defaultMinutes = 10
    static let minutesRange = 1...60
    /// The settings key for the buffer (AppStorage).
    static let minutesKey = "finalLegMinutes"

    var place: Destination
    /// Walk or drive: decides the arrival rules at the door.
    var mode: TravelMode
    var minutes: Int
    var seconds: Double { Double(minutes) * 60 }
}

/// The train someone has picked.
struct TrainChoice: Hashable, Sendable {
    var serviceId: String
    var runDate: String
    var from: Station
    var to: Station
    var finalLeg: FinalLeg?

    /// What the others see: the place at the end of the final leg, or the station.
    var destinationName: String { DisplayName.shortened(finalLeg?.place.name ?? to.name) ?? to.crs }
}

/// This phone's train trip. The Worker follows the train; this mirrors what it says. Kept in a file, so a
/// relaunch carries on with it.
struct TrainTrip: Codable, Equatable, Sendable {
    let destinationName: String
    /// The Worker's departure time, which identifies the trip.
    let leftAt: Double
    let finalLeg: FinalLeg?
    var etaEarly: Double?
    var etaLate: Double?
    var statusText: String
    var isLate: Bool
    /// "Yes, still going": open until then. This phone's own note, so it's carried over when the rest is refreshed.
    var extendedUntil: Double?
    /// "I've arrived" or "End trip" that hasn't reached the Worker yet. Goes when the trip does.
    var savedFinish: SavedFinish?
    /// The groups it's shared with, as the Worker has them. nil: saved by an older version.
    var groupIds: [String]?
    /// The people it's for, as the Worker has them. nil: not known.
    var watcherIds: [String]?

    init(_ shared: SharedTrip, finalLeg: FinalLeg?) {
        destinationName = shared.destinationName
        leftAt = shared.leftAt
        self.finalLeg = finalLeg
        etaEarly = shared.etaEarly
        etaLate = shared.etaLate
        statusText = shared.statusText
        isLate = shared.status == .late
        groupIds = shared.groupIds
        watcherIds = shared.watchers
    }

    /// When the trip ends whatever happens. The Worker applies the same rule.
    var end: TripEnd {
        TripEnd(capAt: TripMath.cap(mode: .train, leftAt: leftAt, firstEta: nil), etaLate: etaLate, extendedUntil: extendedUntil)
    }

    /// With a final leg, the front door only counts from about when the train gets in: starting a trip from home,
    /// or passing it on the train, isn't arriving.
    func arrivalCounts(at now: Double) -> Bool {
        guard let finalLeg, let etaEarly else { return false }
        return now >= etaEarly - finalLeg.seconds - 120
    }

    enum Update: Equatable, Sendable {
        case keep
        case changed(TrainTrip)
        /// Over: what to tell the traveller.
        case finished(String)
    }

    /// This trip against the Worker's latest list. `loadedAt`: when that list arrived; nil if none has.
    func update(from trips: [SharedTrip], unreadable: [UnreadableTrip] = [], loadedAt: Double?) -> Update {
        guard let loadedAt else { return .keep }
        guard let shared = trips.first(where: { $0.mine == true && $0.leftAt == leftAt }) else {
            if unreadable.contains(where: { $0.couldBeMine(leftAt: leftAt) }) { return .keep }
            // Not listed. Just after starting, the Worker's storage may not have caught up yet.
            return loadedAt > leftAt + 120 ? .finished("Trip to \(destinationName) finished") : .keep
        }
        switch shared.status {
        case .arrived: return .finished("\(destinationName): \(shared.statusText)")
        case .cancelled where shared.statusText == "Trip ended": return .finished("Trip to \(destinationName) ended") // expired
        case .cancelled: return .finished("Trip to \(destinationName) ended: \(shared.statusText)")
        case .enRoute, .late:
            var latest = TrainTrip(shared, finalLeg: finalLeg)
            latest.extendedUntil = extendedUntil
            latest.savedFinish = savedFinish
            return latest == self ? .keep : .changed(latest)
        }
    }
}

/// The active train trip, in one file on this phone.
struct TrainTripStore: Sendable {
    let fileURL: URL

    static var onThisPhone: TrainTripStore {
        TrainTripStore(fileURL: ActiveTripStore.onThisPhone.fileURL.deletingLastPathComponent()
            .appendingPathComponent("train-trip.json"))
    }

    func load() -> TrainTrip? {
        guard let data = try? Data(contentsOf: fileURL) else { return nil }
        return try? JSONDecoder().decode(TrainTrip.self, from: data)
    }

    func save(_ trip: TrainTrip) {
        try? FileManager.default.createDirectory(at: fileURL.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? JSONEncoder().encode(trip)
            .write(to: fileURL, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }

    func clear() { try? FileManager.default.removeItem(at: fileURL) }
}

/// The made-up trains the Worker can replay for testing (src/v2/replay.ts).
enum ReplayScenario: String, CaseIterable, Sendable, Identifiable {
    case onTime = "on-time", delayed, platformChange = "platform-change", cancelled, partCancelled = "part-cancelled", overdue
    var id: String { rawValue }
    var label: String {
        switch self {
        case .onTime: "On time"
        case .delayed: "Delayed"
        case .platformChange: "Platform change"
        case .cancelled: "Cancelled"
        case .partCancelled: "Cut short before my station"
        case .overdue: "Overdue"
        }
    }
}

extension KettleAPI {
    func stations() async throws -> [Station] {
        struct Answer: Decodable { let stations: [Station] }
        let answer: Answer = try await sendAuthorised("GET", "/v2/trains/stations")
        return answer.stations
    }

    func departures(from crs: String) async throws -> [TrainDeparture] {
        struct Answer: Decodable { let departures: [TrainDeparture] }
        let answer: Answer = try await sendAuthorised("GET", "/v2/trains/departures?from=\(crs)")
        return answer.departures
    }

    func calls(of train: TrainDeparture, from crs: String) async throws -> [CallingPoint] {
        struct Answer: Decodable { let calls: [CallingPoint] }
        let answer: Answer = try await sendAuthorised(
            "GET", "/v2/trains/calls?serviceId=\(train.serviceId)&runDate=\(train.runDate)&from=\(crs)")
        return answer.calls
    }

    /// Starts a trip on this train. No times and no location: the Worker follows the train.
    func startTrain(_ choice: TrainChoice, groupIds: [String]) async throws -> SharedTrip {
        struct Ref: Encodable { let serviceId: String; let runDate: String; let fromCrs: String; let toCrs: String }
        struct Body: Encodable { let destinationName: String; let mode: TravelMode; let train: Ref; let lastLegSeconds: Double; let start: Bool; let groupIds: [String] }
        struct Answer: Decodable { let trip: SharedTrip }
        let body = Body(destinationName: choice.destinationName, mode: .train,
                        train: Ref(serviceId: choice.serviceId, runDate: choice.runDate,
                                   fromCrs: choice.from.crs, toCrs: choice.to.crs),
                        lastLegSeconds: choice.finalLeg?.seconds ?? 0, start: true, groupIds: groupIds)
        let answer: Answer = try await sendAuthorised("POST", "/v2/groups/trip", body: body)
        return answer.trip
    }

    func startReplay(_ scenario: ReplayScenario) async throws -> SharedTrip {
        struct Body: Encodable { let scenario: String }
        struct Answer: Decodable { let trip: SharedTrip }
        let answer: Answer = try await sendAuthorised("POST", "/v2/debug/replay", body: Body(scenario: scenario.rawValue))
        return answer.trip
    }
}
