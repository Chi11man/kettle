import Foundation

/// A point on the map. Coordinates stay on the phone: the Worker only ever gets names and times (v2 decision 5).
struct Coordinate: Codable, Hashable, Sendable {
    var latitude: Double
    var longitude: Double

    /// Great-circle distance in metres.
    func distance(to other: Coordinate) -> Double {
        let radius = 6_371_000.0
        let lat1 = latitude * .pi / 180, lat2 = other.latitude * .pi / 180
        let dLat = lat2 - lat1, dLon = (other.longitude - longitude) * .pi / 180
        let a = sin(dLat / 2) * sin(dLat / 2) + cos(lat1) * cos(lat2) * sin(dLon / 2) * sin(dLon / 2)
        return 2 * radius * asin(min(1, sqrt(a)))
    }
}

/// One location report from the phone, reduced to what a trip needs.
struct LocationFix: Equatable, Sendable {
    var coordinate: Coordinate
    /// Horizontal accuracy in metres; negative means invalid.
    var accuracy: Double
    var time: Double
}

/// Where a trip goes: a saved place or a search result. Only `name` is sent to the Worker.
struct Destination: Codable, Hashable, Sendable {
    var name: String
    var coordinate: Coordinate
}

/// The trip this phone is making. Kept in a file on the phone, so a relaunch carries on with it.
struct ActiveTrip: Codable, Equatable, Sendable {
    var destination: Destination
    var mode: TravelMode
    var startedAt: Double
    /// The latest estimated arrival (Unix seconds), and when and where it was worked out.
    var eta: Double
    var etaComputedAt: Double
    var etaComputedFrom: Coordinate
    /// The window the Worker last accepted. nil until the first send succeeds.
    var sentWindow: ArrivalWindow?

    /// The window now: the margin is a share of the travel time left, so it narrows on the way.
    func window(now: Double) -> ArrivalWindow {
        TripMath.roadWindow(mode: mode, eta: eta, remainingSeconds: max(0, eta - now))
    }
}

/// When to recompute, send and arrive. Mirrors the Worker's v1 rules (CLAUDE.md, ETA engine).
enum TripRules {
    /// Recompute the ETA at most this often…
    static let recomputeInterval: Double = 120
    /// …and only after moving at least this far since the last ETA.
    static let recomputeDistance: Double = 200
    /// Arrived: this close to the destination…
    static let arrivalRadius: Double = 150
    /// …with a fix at least this accurate (so a coarse fix can't end a trip early).
    static let arrivalAccuracy: Double = 100
    /// Within this distance, location switches to finer updates so the arrival isn't missed.
    static let approachRadius: Double = 1000

    static func shouldRecompute(_ trip: ActiveTrip, at fix: LocationFix) -> Bool {
        fix.time - trip.etaComputedAt >= recomputeInterval
            && fix.coordinate.distance(to: trip.etaComputedFrom) >= recomputeDistance
    }

    static func hasArrived(_ trip: ActiveTrip, at fix: LocationFix) -> Bool {
        fix.accuracy >= 0 && fix.accuracy <= arrivalAccuracy
            && fix.coordinate.distance(to: trip.destination.coordinate) <= arrivalRadius
    }

    static func isApproaching(_ trip: ActiveTrip, at fix: LocationFix) -> Bool {
        fix.coordinate.distance(to: trip.destination.coordinate) <= approachRadius
    }

    /// Send only when the window (whole minutes) has changed since the Worker last accepted one.
    static func needsSending(_ window: ArrivalWindow, lastSent: ArrivalWindow?) -> Bool {
        window != lastSent
    }
}

/// A trip as the Worker shows it to the household (`GET /v2/trips`, `POST /v2/trip`). No coordinates.
struct SharedTrip: Decodable, Hashable, Sendable, Identifiable {
    enum Status: String, Decodable, Sendable {
        case enRoute, late, arrived, cancelled
    }

    let travellerId: String
    let traveller: String
    let destinationName: String
    let mode: TravelMode
    let leftAt: Double
    let etaEarly: Double?
    let etaLate: Double?
    let window: String?
    let leftText: String
    let status: Status
    let statusText: String
    let updatedAt: Double
    /// Only in `GET /v2/trips`: whether it's the caller's own trip.
    let mine: Bool?

    var id: String { travellerId }
}

struct TripsAnswer: Decodable, Sendable {
    let now: Double
    let trips: [SharedTrip]
}

/// The active trip, in one file on this phone.
struct ActiveTripStore: Sendable {
    let fileURL: URL

    static var onThisPhone: ActiveTripStore {
        let files = FileManager.default
        let folder = files.containerURL(forSecurityApplicationGroupIdentifier: Config.appGroup)
            ?? files.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        return ActiveTripStore(fileURL: folder.appendingPathComponent("active-trip.json"))
    }

    func load() -> ActiveTrip? {
        guard let data = try? Data(contentsOf: fileURL) else { return nil }
        return try? JSONDecoder().decode(ActiveTrip.self, from: data)
    }

    func save(_ trip: ActiveTrip) {
        try? FileManager.default.createDirectory(at: fileURL.deletingLastPathComponent(),
                                                 withIntermediateDirectories: true)
        try? JSONEncoder().encode(trip)
            .write(to: fileURL, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }

    func clear() {
        try? FileManager.default.removeItem(at: fileURL)
    }
}
