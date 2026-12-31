import Foundation

/// What to do with a Live Activity on this phone, given the trips shared with this person, from the Worker. Normally the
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

    /// A test activity (Account → Send me a test Live Activity, travellerId "test") matches no trip: it stays
    /// this long after it started, then goes.
    static let testTravellerId = "test"
    static let testLifetime: Double = 10 * 60

    /// Whether an activity already on this phone makes way for a new one: the same person's earlier trip, such as
    /// a cancelled train still showing. The Worker ends it too; this doesn't depend on that push arriving.
    static func isReplaced(_ old: KettleTripAttributes, by new: KettleTripAttributes) -> Bool {
        old.travellerId == new.travellerId && old.leftAt < new.leftAt
    }

    /// Whether a new activity shows a trip this phone is already showing: the first one stays.
    static func isDuplicate(_ new: KettleTripAttributes, of old: KettleTripAttributes) -> Bool {
        new.travellerId != testTravellerId && new.travellerId == old.travellerId && new.leftAt == old.leftAt
    }

    static func decide(_ activity: KettleTripAttributes, trips: [SharedTrip], unreadable: [UnreadableTrip] = [], now: Date = Date()) -> Decision {
        if activity.travellerId == testTravellerId {
            guard now.timeIntervalSince1970 >= activity.leftAt + testLifetime else { return .keep }
            return .end(LiveTripState(destinationName: "Test", etaEarly: nil, etaLate: nil, state: .cancelled,
                                      statusText: "Test finished", updatedAt: activity.leftAt,
                                      headline: "Test"), dismissAfter: nil)
        }
        let cancelled = LiveTripState(destinationName: "", etaEarly: nil, etaLate: nil, state: .cancelled,
                                      statusText: "Trip ended", updatedAt: activity.leftAt)
        // The same person's same trip: a newer trip (another leftAt) means this one is over.
        guard let trip = trips.first(where: { $0.travellerId == activity.travellerId && $0.leftAt == activity.leftAt })
        else {
            let isUnreadable = unreadable.contains { $0.couldBe(travellerId: activity.travellerId, leftAt: activity.leftAt) }
            return isUnreadable ? .keep : .end(cancelled, dismissAfter: nil)
        }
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
            ended.statusText = "Trip ended"
            return .end(ended, dismissAfter: nil)
        }
    }
}
