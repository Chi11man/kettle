import Foundation
#if canImport(ActivityKit)
import ActivityKit
#endif

/// The Live Activity shown on the *other* members' phones while someone travels. The Worker starts, updates and
/// ends it by APNs (src/v2/push.ts), so these two types must match the Worker's JSON exactly: default decoding,
/// times in Unix seconds. fixtures/live-activity.json is the shared example, checked on both sides.
/// Fixed for the activity's life: who, how, and when they left (which identifies the trip).
struct KettleTripAttributes: Codable, Hashable, Sendable {
    typealias ContentState = LiveTripState

    var travellerId: String
    var travellerName: String
    var mode: TravelMode
    var leftAt: Double
}

/// Everything that changes during the trip, including the destination (so a mid-trip change updates it).
struct LiveTripState: Codable, Hashable, Sendable {
    var destinationName: String
    var etaEarly: Double?
    var etaLate: Double?
    var state: TripState
    var statusText: String
    var updatedAt: Double
    /// A late train (its status line says by how much), or a trip past its window ("Running late"). Absent otherwise.
    var late: Bool? = nil
    /// The main line of a trip that ended early, in place of the window: "Train cancelled". Absent otherwise.
    var headline: String? = nil
}

#if canImport(ActivityKit)
extension KettleTripAttributes: ActivityAttributes {}
#endif
