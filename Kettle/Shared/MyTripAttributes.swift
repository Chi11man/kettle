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
    /// "Sent to Sam": whether the others have been sent it. nil: no one to send to.
    var sentLine: String?
    /// "Still heading…?" is open: offer "Yes, still going".
    var isAsking: Bool? = nil
    /// Location has gone, so the others aren't getting anything newer. In place of the line above, late or not.
    var warning: String? = nil
}

extension LiveTripState {
    /// When the ring reaches "Now". As the stale date, it makes iOS redraw then.
    var countdownEnd: Date? {
        TripMath.middle(etaEarly: etaEarly, etaLate: etaLate).map { Date(timeIntervalSince1970: $0) }
    }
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
