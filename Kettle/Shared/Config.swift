import Foundation

/// App-wide constants. Window margins mirror the Worker's src/tripMath.ts; fixtures/trip-math.json keeps them in step.
enum Config {
    /// The name people see (Home Screen, sign-in, invites). "Kettle" remains the project's and the web app's name.
    static let appName = "Two Sugars"
    static let appGroup = "group.com.callum.kettle"
    static let timeZone = TimeZone(identifier: "Europe/London")!

    /// The hard end of a trip nobody ended (TripMath.cap and expiry). Mirrors src/tripMath.ts.
    static let expireAfterLate: TimeInterval = 45 * 60
    static let maxTrip: TimeInterval = 12 * 3600
    static let minCap: TimeInterval = 4 * 3600

    /// How an arrival window is built around a central ETA: `early = floorMin(eta - earlyLead)`,
    /// `late = ceilMin(eta + max(minLateMargin, lateShare × remaining travel))`.
    struct WindowRule: Sendable, Equatable {
        let earlyLead: TimeInterval
        let minLateMargin: TimeInterval
        let lateShare: Double
    }

    static let drive = WindowRule(earlyLead: 2 * 60, minLateMargin: 3 * 60, lateShare: 0.10)
    static let walk = WindowRule(earlyLead: 1 * 60, minLateMargin: 2 * 60, lateShare: 0)
    /// Riders differ more in speed than cars do, and it adds up with distance.
    static let cycle = WindowRule(earlyLead: 2 * 60, minLateMargin: 3 * 60, lateShare: 0.15)
    static let transit = WindowRule(earlyLead: 2 * 60, minLateMargin: 5 * 60, lateShare: 0.15)
    /// For trains the share is of the last leg (station → destination), not the whole journey.
    static let train = WindowRule(earlyLead: 1 * 60, minLateMargin: 3 * 60, lateShare: 0.20)
}
