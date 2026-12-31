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

    /// Drive, walk, cycle or transit (the widest margins, so also for a mode this build doesn't know). The margin is a share of the *remaining* travel time, so the window narrows en route.
    /// Train uses train margins with no last leg (a whole-journey estimate, before live train data).
    static func roadWindow(mode: TravelMode, eta: Double, remainingSeconds: Double) -> ArrivalWindow {
        switch mode {
        case .train: return apply(Config.train, eta: eta, share: 0)
        case .drive: return apply(Config.drive, eta: eta, share: max(0, remainingSeconds))
        case .walk: return apply(Config.walk, eta: eta, share: max(0, remainingSeconds))
        case .cycle: return apply(Config.cycle, eta: eta, share: max(0, remainingSeconds))
        case .transit, .other: return apply(Config.transit, eta: eta, share: max(0, remainingSeconds))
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

    /// The safety cap: when a trip ends however its window moves or often it's extended. Twice the first journey time
    /// plus an hour, between 4 and 12 hours; 12 hours for a train. `firstEta`: the middle of the first window.
    /// The Worker works out the same (src/tripMath.ts).
    static func cap(mode: TravelMode, leftAt: Double, firstEta: Double?) -> Double {
        if mode == .train { return leftAt + Config.maxTrip }
        let wanted = firstEta.map { 2 * ($0 - leftAt) + 3600 } ?? 0
        return leftAt + min(Config.maxTrip, max(Config.minCap, wanted))
    }

    /// The hard end of a trip: 45 min after its window, or as late as the traveller extended it, but never past the cap.
    static func expiry(capAt: Double, etaLate: Double?, extendedUntil: Double?) -> Double {
        guard let etaLate else { return capAt }
        return min(capAt, max(etaLate + Config.expireAfterLate, extendedUntil ?? 0))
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
