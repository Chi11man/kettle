import Foundation
#if canImport(ActivityKit)
import ActivityKit
#endif

/// The Live Activity on the *traveller's own* phone: their window, and buttons to end the trip. Started, updated and
/// ended by the app itself, never by push. A type of its own, so nothing that handles the others' activities
/// (KettleTripAttributes) can touch it.
struct MyTripAttributes: Codable, Hashable, Sendable {
    typealias ContentState = MyTripState

    var mode: TravelMode
    /// Identifies the trip (`ActiveTrip.id`).
    var trip: Double
}

struct MyTripState: Codable, Hashable, Sendable {
    var trip: LiveTripState
}

#if canImport(ActivityKit)
extension MyTripAttributes: ActivityAttributes {}
#endif

extension LiveTripDisplay {
    /// The traveller's own trip: "You · Home".
    init(_ mine: MyTripAttributes, state: MyTripState, isStale: Bool, now: Date = Date()) {
        self.init(attributes: KettleTripAttributes(travellerId: "me", travellerName: "You", mode: mine.mode, leftAt: mine.trip),
                  state: state.trip, isStale: isStale, now: now)
    }
}
