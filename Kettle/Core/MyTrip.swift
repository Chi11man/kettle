import Foundation

// What the traveller's own Live Activity shows, from the trip on this phone.

extension ActiveTrip {
    var liveState: LiveTripState {
        LiveTripState(destinationName: destination.name, etaEarly: sentWindow?.etaEarly, etaLate: sentWindow?.etaLate,
                      state: .enRoute, statusText: "On the way", updatedAt: etaComputedAt)
    }
}

extension TrainTrip {
    var liveState: LiveTripState {
        LiveTripState(destinationName: destinationName, etaEarly: etaEarly, etaLate: etaLate, state: .enRoute,
                      statusText: statusText, updatedAt: leftAt, late: isLate ? true : nil)
    }
}

extension LiveTripState {
    /// The last thing shown for a trip that reached its hard end.
    static func expired(destinationName: String, now: Double) -> LiveTripState {
        LiveTripState(destinationName: destinationName, etaEarly: nil, etaLate: nil, state: .cancelled,
                      statusText: "No arrival recorded", updatedAt: now, headline: "Trip ended")
    }
}
