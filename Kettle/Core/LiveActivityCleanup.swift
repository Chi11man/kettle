import Foundation

/// What to do with a Live Activity on this phone, given the household's trips from the Worker. Normally the
/// Worker's pushes end activities; this catches the ones a push couldn't reach (offline, or the phone hadn't
/// reported the activity's token yet), whenever the app is open and has fresh trips.
enum LiveActivityCleanup {
    enum Decision: Equatable, Sendable {
        /// The trip is still under way.
        case keep
        /// The trip has finished: show how it ended, then go (after `dismissAfter` seconds, or at once if nil).
        case end(LiveTripState, dismissAfter: Double?)
    }

    /// Arrived stays a little while, as the Worker's own end push does; anything else goes at once.
    static let arrivedDismissAfter: Double = 5 * 60

    static func decide(_ activity: KettleTripAttributes, trips: [SharedTrip]) -> Decision {
        let cancelled = LiveTripState(destinationName: "", etaEarly: nil, etaLate: nil, state: .cancelled,
                                      statusText: "Cancelled", updatedAt: activity.leftAt)
        // The same person's same trip: a newer trip (another leftAt) means this one is over.
        guard let trip = trips.first(where: { $0.travellerId == activity.travellerId && $0.leftAt == activity.leftAt })
        else { return .end(cancelled, dismissAfter: nil) }
        let state = LiveTripState(destinationName: trip.destinationName, etaEarly: trip.etaEarly, etaLate: trip.etaLate,
                                  state: .enRoute, statusText: trip.statusText, updatedAt: trip.updatedAt)
        switch trip.status {
        case .enRoute, .late:
            return .keep
        case .arrived:
            var arrived = state
            arrived.state = .arrived
            return .end(arrived, dismissAfter: arrivedDismissAfter)
        case .cancelled:
            var ended = state
            ended.state = .cancelled
            return .end(ended, dismissAfter: nil)
        }
    }
}
