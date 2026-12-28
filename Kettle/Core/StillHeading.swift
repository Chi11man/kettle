import Foundation

/// What the traveller can do to end a trip, from the app, the Live Activity or the "Still heading…?" notification.
enum TripButton: String, Sendable {
    case arrived, end
}

/// The question at the late end of the window, as a notification on the traveller's own phone. iOS delivers it even if
/// the app is asleep or closed. Pure; App/StillHeadingAlert.swift schedules it.
enum StillHeading: Sendable {
    static let id = "still-heading"
    /// userInfo key: which trip it's about (`ActiveTrip.id`), so an old question can't end a newer trip.
    static let tripKey = "trip"

    static func question(place: String) -> String {
        let isHome = place.trimmingCharacters(in: .whitespaces).lowercased() == "home"
        return "Still heading \(isHome ? "home" : "to \(place)")? Tap to end the trip."
    }

    /// Seconds from now until the late end of the window. nil: it has passed, so there's nothing new to ask.
    static func delay(etaLate: Double, now: Double) -> Double? {
        etaLate > now ? max(1, etaLate - now) : nil
    }
}
