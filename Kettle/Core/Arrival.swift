import Foundation

/// When a trip counts as arrived. Strict on purpose: in the M3 field test a 150 m circle ended a walk on the
/// street behind the house, close in a straight line but a 4-minute walk round. Now it takes all of:
/// a small radius for the mode, accurate fixes, the phone staying there, and MapKit agreeing that under a
/// minute of the journey is left. "I've arrived" is always there as the manual override.
enum ArrivalRules {
    /// Only fixes at least this accurate (metres) count towards arriving.
    static let accuracy: Double = 25
    /// Confirmed after this many qualifying fixes in a row…
    static let confirmFixes = 2
    /// …or this long (seconds) after the first, with nothing since showing the phone has left.
    static let confirmSeconds: Double = 30
    /// MapKit must say less than this (seconds) is left of the journey.
    static let maxRemainingSeconds: Double = 60
    /// While waiting at the radius, ask MapKit again at most this often (seconds).
    static let etaRecheckSeconds: Double = 30

    /// How close (metres) to the destination counts as there.
    static func radius(for mode: TravelMode) -> Double {
        switch mode {
        case .walk: 40
        case .cycle: 50 // nearly to the door, with room to lock up
        case .drive: 80
        case .transit, .train: 60
        case .other: 40 // the strictest
        }
    }

    /// The mode for the final MapKit check. A transit trip ends on foot: MapKit has no transit route for the
    /// last few metres. The rest are asked about as themselves.
    static func etaMode(for mode: TravelMode) -> TravelMode {
        switch mode {
        case .transit, .train: .walk
        default: mode
        }
    }

    /// MapKit's answer for the time left. No answer (offline, no route) is not an arrival.
    static func etaConfirms(_ seconds: Double?) -> Bool {
        guard let seconds else { return false }
        return seconds < maxRemainingSeconds
    }
}

/// Arrival detection for one trip. Feed it every fix; when the phone has settled inside the radius it asks
/// for MapKit's time left, and `ArrivalRules.etaConfirms` decides.
struct ArrivalCheck: Equatable, Sendable {
    enum Step: Equatable, Sendable {
        case keepGoing
        /// Settled inside the radius: ask MapKit for the time left from `from` (the last accurate fix).
        case askETA(from: Coordinate)
    }

    let destination: Coordinate
    let mode: TravelMode
    /// The current run of fixes inside the radius: when it began, how many qualified, the last good one.
    private(set) var insideSince: Double?
    private(set) var qualifyingFixes = 0
    private(set) var lastQualifying: Coordinate?
    private(set) var lastAskedAt: Double?

    init(destination: Coordinate, mode: TravelMode) {
        self.destination = destination
        self.mode = mode
    }

    init(trip: ActiveTrip) {
        self.init(destination: trip.destination.coordinate, mode: trip.mode)
    }

    var radius: Double { ArrivalRules.radius(for: mode) }

    /// Accurate, and inside the radius.
    func qualifies(_ fix: LocationFix) -> Bool {
        fix.accuracy >= 0 && fix.accuracy <= ArrivalRules.accuracy
            && fix.coordinate.distance(to: destination) <= radius
    }

    /// Evidence the phone is outside: an accurate fix outside the radius, or a coarse one that is outside
    /// however wrong it is. A coarse fix that might be inside proves nothing either way.
    func showsOutside(_ fix: LocationFix) -> Bool {
        guard fix.accuracy >= 0 else { return false }
        let distance = fix.coordinate.distance(to: destination)
        return distance > radius && (fix.accuracy <= ArrivalRules.accuracy || distance - fix.accuracy > radius)
    }

    mutating func observe(_ fix: LocationFix) -> Step {
        if qualifies(fix) {
            if insideSince == nil { insideSince = fix.time }
            qualifyingFixes += 1
            lastQualifying = fix.coordinate
        } else if showsOutside(fix) {
            self = ArrivalCheck(destination: destination, mode: mode)
            return .keepGoing
        }
        guard let since = insideSince, let from = lastQualifying else { return .keepGoing }
        let settled = qualifyingFixes >= ArrivalRules.confirmFixes || fix.time - since >= ArrivalRules.confirmSeconds
        guard settled else { return .keepGoing }
        if let asked = lastAskedAt, fix.time - asked < ArrivalRules.etaRecheckSeconds { return .keepGoing }
        lastAskedAt = fix.time
        return .askETA(from: from)
    }

    /// Still in a run inside the radius (checked again when MapKit answers, in case the phone left meanwhile).
    var isInside: Bool { insideSince != nil }
}
