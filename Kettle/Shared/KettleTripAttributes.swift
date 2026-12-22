#if canImport(ActivityKit)
import ActivityKit
import Foundation

/// The Live Activity shown on the *other* members' phones while someone travels.
/// Fixed part: who and when they left. ContentState: everything that changes, including the destination
/// (so a mid-trip change updates it). Times are Unix seconds, matching the Worker's push payloads.
struct KettleTripAttributes: ActivityAttributes, Sendable {
    struct ContentState: Codable, Hashable, Sendable {
        var destinationName: String
        var etaEarly: Double?
        var etaLate: Double?
        var state: TripState
        var statusText: String
        var updatedAt: Double
    }

    var householdId: String
    var travellerId: String
    var travellerName: String
    var mode: TravelMode
    var leftAt: Double
}
#endif
