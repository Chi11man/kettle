import Foundation

/// The two ways a traveller ends a trip.
enum TripFinish: String, Codable, Sendable {
    case arrived, ended
}

/// "I've arrived" or "End trip" tapped with no connection: kept with the trip and sent again until the Worker accepts it.
/// It names its trip, so the Worker never ends another. Asking first tells the traveller the right thing if it's already over.
struct SavedFinish: Codable, Equatable, Sendable {
    let how: TripFinish
    /// The `leftAt` of the trip it was tapped for.
    let trip: Double

    /// Whether it's still for this phone's current trip, and that hasn't expired.
    func applies(to current: Double?, end: TripEnd?, now: Double) -> Bool {
        guard let end else { return false }
        return current == trip && now < end.expiresAt
    }

    enum Check: Equatable, Sendable {
        case send
        /// That trip has already ended, or another has taken its place: drop this.
        case over
        /// The Worker's storage may not have caught up with the start yet.
        case wait
    }

    /// Against the Worker's trips, loaded just before sending.
    func check(_ answer: TripsAnswer) -> Check {
        let mine = answer.trips.first { $0.mine == true }
        if let mine, mine.leftAt == trip {
            switch mine.status {
            case .enRoute, .late: return .send
            case .arrived, .cancelled: return .over
            }
        }
        if let mine, mine.leftAt > trip { return .over }
        // It may be there but unreadable. Sending names the trip, so the Worker can't end another.
        if answer.unreadable.contains(where: { $0.couldBeMine(leftAt: trip) }) { return .send }
        if answer.unreadable.contains(where: { $0.mine == true && ($0.leftAt ?? 0) > trip }) { return .over }
        return answer.now < trip + 120 ? .wait : .over
    }

    /// What the traveller is told while it waits. `whileAsleep`: location is keeping the app running with the phone
    /// locked, so it's sent by itself; otherwise only once the app is open.
    static func explanation(_ how: TripFinish, whileAsleep: Bool) -> String {
        (how == .arrived ? "Couldn't tell the others you've arrived." : "Couldn't end the trip.") + " Can't connect right now. "
            + (whileAsleep ? "It will be sent when there's a connection." : "It will be sent when there's a connection and \(Config.appName) is open.")
    }

    /// On the trip's card.
    var waitingText: String {
        how == .arrived ? "Waiting for a connection to tell the others you've arrived." : "Waiting for a connection to end this trip."
    }
}
