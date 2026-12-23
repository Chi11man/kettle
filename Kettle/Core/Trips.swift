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

/// How hard the phone's location works during a trip.
enum LocationPrecision: Sendable {
    /// `far`: on a train, miles from the final leg.
    case far, low, approach, doorstep
}

/// When to recompute and send. Arrival has its own, stricter rules (Arrival.swift).
enum TripRules {
    /// Recompute the ETA at most this often…
    static let recomputeInterval: Double = 120
    /// …and only after moving at least this far since the last ETA.
    static let recomputeDistance: Double = 200
    /// Within this distance, location switches to finer updates so the arrival isn't missed.
    static let approachRadius: Double = 1000

    static func shouldRecompute(_ trip: ActiveTrip, at fix: LocationFix) -> Bool {
        fix.time - trip.etaComputedAt >= recomputeInterval
            && fix.coordinate.distance(to: trip.etaComputedFrom) >= recomputeDistance
    }

    /// How hard location should work: low power on the way, finer within 1 km, and every fix near the door
    /// (twice the arrival radius), so arrival can be confirmed by consecutive fixes (see `ArrivalCheck`).
    static func precision(_ trip: ActiveTrip, at fix: LocationFix) -> LocationPrecision {
        let distance = fix.coordinate.distance(to: trip.destination.coordinate)
        if distance <= 2 * ArrivalRules.radius(for: trip.mode) { return .doorstep }
        return distance <= approachRadius ? .approach : .low
    }

    /// On a train with a final leg, location only matters near the destination. iOS won't let it start in the
    /// background, so it runs from the start, as coarsely as it can.
    static let trainFarRadius: Double = 5000

    static func precision(_ leg: FinalLeg, at fix: LocationFix) -> LocationPrecision {
        let distance = fix.coordinate.distance(to: leg.place.coordinate)
        if distance > trainFarRadius { return .far }
        if distance <= 2 * ArrivalRules.radius(for: leg.mode) { return .doorstep }
        return distance <= approachRadius ? .approach : .low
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
