import Foundation

/// What the traveller can do about a trip, from the app, the Live Activity or the "Still heading…?" notification.
enum TripButton: String, Sendable {
    case arrived, end, stillGoing
}

/// The question at the late end of the window, as a notification on the traveller's own phone. iOS delivers it even if
/// the app is asleep or closed. Pure; App/StillHeadingAlert.swift schedules it.
enum StillHeading: Sendable {
    static let id = "still-heading"
    /// The same question once the trip already runs to its cap: "Yes, still going" isn't offered.
    static let atLimitID = "still-heading-at-limit"

    static func category(canExtend: Bool) -> String { canExtend ? id : atLimitID }

    /// The buttons on each kind of question. nil: not one of ours.
    static func buttons(category: String) -> [TripButton]? {
        switch category {
        case id: [.stillGoing, .arrived, .end]
        case atLimitID: [.arrived, .end]
        default: nil
        }
    }

    /// The answer to "Yes, still going" from an old question, once the trip can't go on any longer.
    static let limitReached = "This trip has reached its limit. Start a new one with Go."
    /// userInfo key: which trip it's about (`ActiveTrip.id`), so an old question can't end a newer trip.
    static let tripKey = "trip"

    static func question(place: String) -> String {
        let isHome = place.trimmingCharacters(in: .whitespaces).lowercased() == "home"
        return "Still heading \(isHome ? "home" : "to \(place)")? Tap to end the trip."
    }

    /// Seconds from now until it's time to ask. nil: it has passed, so there's nothing new to ask.
    static func delay(until askAt: Double, now: Double) -> Double? {
        askAt > now ? max(1, askAt - now) : nil
    }
}

/// The part of a trip that decides when it ends by itself, for either kind of trip.
struct TripEnd: Equatable, Sendable {
    let capAt: Double
    let etaLate: Double?
    let extendedUntil: Double?

    var expiresAt: Double { TripMath.expiry(capAt: capAt, etaLate: etaLate, extendedUntil: extendedUntil) }

    /// When to ask "Still heading…?": at the late end of the window or, after "Yes", when they should be there by.
    /// Either way that leaves 45 minutes to answer.
    var askAt: Double? {
        guard let etaLate else { return nil }
        return max(etaLate, (extendedUntil ?? 0) - Config.expireAfterLate)
    }

    /// Whether "Yes, still going" would change anything: not once the trip runs to its cap.
    var canExtend: Bool { expiresAt < capAt }

    /// "Yes, still going" is too late, or would change nothing.
    func isAtLimit(now: Double) -> Bool { !canExtend || now >= capAt }

    /// The question is open: the Live Activity offers the answer.
    func isAsking(now: Double) -> Bool {
        guard let askAt else { return false }
        return canExtend && now >= askAt
    }

    /// "Yes, still going": the journey time left from here, plus 45 minutes. Never sooner than it would end anyway.
    func extended(now: Double, remaining: Double) -> Double {
        min(capAt, max(expiresAt, now + max(0, remaining) + Config.expireAfterLate))
    }
}
