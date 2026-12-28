import Foundation

/// An arrival window in Unix seconds.
struct ArrivalWindow: Codable, Hashable, Sendable {
    var etaEarly: Double
    var etaLate: Double
}

/// The window maths. Mirrors the Worker's src/tripMath.ts exactly; both are tested against fixtures/trip-math.json.
enum TripMath {
    static func floorMin(_ t: Double) -> Double { (t / 60).rounded(.down) * 60 }
    static func ceilMin(_ t: Double) -> Double { (t / 60).rounded(.up) * 60 }

    /// Drive, walk or transit. The margin is a share of the *remaining* travel time, so the window narrows en route.
    /// Train uses train margins with no last leg (a whole-journey estimate, before live train data).
    static func roadWindow(mode: TravelMode, eta: Double, remainingSeconds: Double) -> ArrivalWindow {
        switch mode {
        case .train: return apply(Config.train, eta: eta, share: 0)
        case .drive: return apply(Config.drive, eta: eta, share: max(0, remainingSeconds))
        case .walk: return apply(Config.walk, eta: eta, share: max(0, remainingSeconds))
        case .transit: return apply(Config.transit, eta: eta, share: max(0, remainingSeconds))
        }
    }

    /// A train trip: the live expected arrival at the destination station plus the last leg. Nil when cancelled.
    static func trainWindow(expectedArrival: Double, lastLegSeconds: Double, cancelled: Bool = false) -> ArrivalWindow? {
        if cancelled { return nil }
        let lastLeg = max(0, lastLegSeconds)
        return apply(Config.train, eta: expectedArrival + lastLeg, share: lastLeg)
    }

    /// The middle of a window, to the nearest minute (halves go later): what the countdown ring counts down to.
    static func middle(etaEarly: Double?, etaLate: Double?) -> Double? {
        guard let etaEarly, let etaLate else { return nil }
        return ((etaEarly + etaLate) / 2 / 60 + 0.5).rounded(.down) * 60
    }

    /// The hard end of a trip nobody ended: 45 min after its window, or 4 h after it started (12 h for a train),
    /// whichever comes first. The Worker works out the same (src/tripMath.ts).
    static func expiry(mode: TravelMode, leftAt: Double, etaLate: Double?) -> Double {
        let cap = leftAt + (mode == .train ? Config.maxTrainTrip : Config.maxRoadTrip)
        guard let etaLate else { return cap }
        return min(cap, etaLate + Config.expireAfterLate)
    }

    private static func apply(_ rule: Config.WindowRule, eta: Double, share base: Double) -> ArrivalWindow {
        ArrivalWindow(
            etaEarly: floorMin(eta - rule.earlyLead),
            etaLate: ceilMin(eta + max(rule.minLateMargin, rule.lateShare * base))
        )
    }

    // MARK: Formatting (Europe/London, 24-hour)

    private static let london: Calendar = {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = Config.timeZone
        return calendar
    }()

    /// "18:40"
    static func formatTime(_ t: Double) -> String {
        let parts = london.dateComponents([.hour, .minute], from: Date(timeIntervalSince1970: t))
        return twoDigits(parts.hour ?? 0) + ":" + twoDigits(parts.minute ?? 0)
    }

    /// "18:40–18:55" (en dash), or nil if either end is missing.
    static func formatWindow(etaEarly: Double?, etaLate: Double?) -> String? {
        guard let etaEarly, let etaLate else { return nil }
        return formatTime(etaEarly) + "\u{2013}" + formatTime(etaLate)
    }

    private static func twoDigits(_ n: Int) -> String { n < 10 ? "0\(n)" : "\(n)" }
}
