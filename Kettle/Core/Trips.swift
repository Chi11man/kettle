import Foundation

/// A point on the map. Coordinates stay on the phone: the Worker only ever gets names and times.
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
    /// When the Worker last accepted anything about this trip. nil: saved by an older version.
    var acceptedAt: Double?
    /// The Worker's departure time, which identifies the trip in every update. nil: saved by an older version.
    var leftAt: Double?
    /// Where the phone last was after moving `TripRules.movedDistance`, and when. nil: not since the start.
    var restingAt: Coordinate?
    var movedAt: Double?
    /// The safety cap, fixed at the start. nil: saved by an older version.
    var capAt: Double?
    /// "Yes, still going": open until then.
    var extendedUntil: Double?
    /// "I've arrived" or "End trip" that hasn't reached the Worker yet. Goes when the trip does.
    var savedFinish: SavedFinish?
    /// The groups it's shared with, as the Worker has them. nil: saved by an older version.
    var groupIds: [String]?
    /// The people it's for, as the Worker has them. nil: not known.
    var watcherIds: [String]?

    var id: Double { leftAt ?? startedAt }

    /// When the trip ends whatever happens: worked out from what the Worker was last told, so both agree.
    var end: TripEnd {
        TripEnd(capAt: capAt ?? TripMath.cap(mode: mode, leftAt: id, firstEta: nil),
                etaLate: sentWindow?.etaLate ?? window(now: etaComputedAt).etaLate, extendedUntil: extendedUntil)
    }

    /// The Worker has the trip, with this as its first window.
    mutating func started(leftAt: Double, window: ArrivalWindow) {
        self.leftAt = leftAt
        sentWindow = window
        acceptedAt = leftAt
        capAt = TripMath.cap(mode: mode, leftAt: leftAt,
                             firstEta: TripMath.middle(etaEarly: window.etaEarly, etaLate: window.etaLate))
    }

    /// Takes a new answer from MapKit (nil: it had none, so the last ETA stands) for the position `from`.
    mutating func recalculated(seconds: Double?, from: Coordinate, now: Double) {
        if from.distance(to: restingAt ?? etaComputedFrom) >= TripRules.movedDistance {
            restingAt = from
            movedAt = now
        } else if restingAt == nil {
            restingAt = etaComputedFrom
        }
        if let seconds {
            let fresh = now + seconds
            eta = TripRules.holdsWindow(self, at: from, now: now) ? min(eta, fresh) : fresh
        }
        etaComputedAt = now
        etaComputedFrom = from
    }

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
    /// Recalculate once the last ETA is this old, moving or not: in a queue, the arrival slips while the phone stands
    /// still. With a look every `tick`, that's always within 2 minutes.
    static let recomputeInterval: Double = 100
    static let tick: Double = 15
    /// Moving less than this counts as standing still.
    static let movedDistance: Double = 200
    /// Standing still this long (seconds) near the destination, or `restAnywhere` elsewhere, isn't traffic: the window
    /// stops sliding along with the clock. It can then pass, so the trip shows late, the traveller is asked, and it ends.
    static let restNearDestination: Double = 5 * 60
    static let restAnywhere: Double = 30 * 60
    static let nearDestination: Double = 300
    /// Within this distance, location switches to finer updates so the arrival isn't missed.
    static let approachRadius: Double = 1000

    static func shouldRecompute(_ trip: ActiveTrip, now: Double) -> Bool {
        now - trip.etaComputedAt >= recomputeInterval
    }

    static func holdsWindow(_ trip: ActiveTrip, at point: Coordinate, now: Double) -> Bool {
        let still = now - (trip.movedAt ?? trip.startedAt)
        let near = point.distance(to: trip.destination.coordinate) <= nearDestination
        return still >= (near ? restNearDestination : restAnywhere)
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

    /// With nothing accepted for this long, the same window is sent again: the trip is still going. The Worker notes when,
    /// and sends nobody anything.
    static let stillHereAfter: Double = 10 * 60

    /// Send when the window (whole minutes) has changed since the Worker last accepted one, or to say "still here".
    static func needsSending(_ window: ArrivalWindow, for trip: ActiveTrip, now: Double) -> Bool {
        window != trip.sentWindow || now - (trip.acceptedAt ?? 0) >= stillHereAfter
    }
}

/// A trip as the Worker shows it (`GET /v2/trips`, `POST /v2/groups/trip`). No coordinates.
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
    /// Only for the caller's own trip, once the Worker has tried to send it: in the answer to Go, and in `GET /v2/trips`.
    let sentTo: [SentTo]?
    /// Only for the caller's own trip: the groups it's shared with.
    let groupIds: [String]?
    /// Only for the caller's own trip: the people it's for. Settled at Go, so someone who joins later isn't one of them.
    /// nil: a Worker from before that.
    let watchers: [String]?

    var id: String { travellerId }
}

/// A trip in the Worker's list that this build can't read, probably from a newer app: whatever of it can be. It's still
/// under way as far as anyone here knows, so it's never taken for one that's over.
struct UnreadableTrip: Decodable, Hashable, Sendable {
    var travellerId: String?
    var leftAt: Double?
    var mine: Bool?

    private enum Keys: String, CodingKey { case travellerId, leftAt, mine }

    init(travellerId: String? = nil, leftAt: Double? = nil, mine: Bool? = nil) {
        self.travellerId = travellerId
        self.leftAt = leftAt
        self.mine = mine
    }

    init(from decoder: any Decoder) throws {
        let c = try? decoder.container(keyedBy: Keys.self)
        travellerId = try? c?.decode(String.self, forKey: .travellerId)
        leftAt = try? c?.decode(Double.self, forKey: .leftAt)
        mine = try? c?.decode(Bool.self, forKey: .mine)
    }

    /// Whether it may be this person's own trip that left then.
    func couldBeMine(leftAt trip: Double) -> Bool { mine != false && (leftAt ?? trip) == trip }

    /// Whether it may be this traveller's trip that left then.
    func couldBe(travellerId id: String, leftAt trip: Double) -> Bool { (travellerId ?? id) == id && (leftAt ?? trip) == trip }
}

/// One that can't be read doesn't take the others with it.
struct TripsAnswer: Decodable, Sendable {
    let now: Double
    let trips: [SharedTrip]
    var unreadable: [UnreadableTrip] = []

    private enum Keys: String, CodingKey { case now, trips }

    private enum Entry: Decodable {
        case trip(SharedTrip), unreadable(UnreadableTrip)
        init(from decoder: any Decoder) throws {
            if let trip = try? SharedTrip(from: decoder) { self = .trip(trip) } else { self = .unreadable(try UnreadableTrip(from: decoder)) }
        }
    }

    init(now: Double, trips: [SharedTrip], unreadable: [UnreadableTrip] = []) {
        self.now = now
        self.trips = trips
        self.unreadable = unreadable
    }

    init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: Keys.self)
        now = try c.decode(Double.self, forKey: .now)
        let entries = try c.decode([Entry].self, forKey: .trips)
        trips = entries.compactMap { if case .trip(let trip) = $0 { trip } else { nil } }
        unreadable = entries.compactMap { if case .unreadable(let trip) = $0 { trip } else { nil } }
    }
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
