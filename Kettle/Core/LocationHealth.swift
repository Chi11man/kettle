import Foundation

/// Whether a trip's location is still working, from when the last fix was taken. Being parked or in a queue isn't lost
/// location: standing still, iOS may send few fixes or none, so silence alone proves nothing. After a while of it the app
/// asks for a finer fix, which a phone that knows where it is gives within moments; only if none comes is location lost.
struct LocationHealth: Equatable, Sendable {
    enum State: Equatable, Sendable {
        case working
        /// No fix for a while: a finer one has been asked for.
        case checking
        case lost
        /// Location is switched off for this app, or altogether.
        case refused
    }

    /// Fixes this old (seconds) start a check.
    static let checkAfter: Double = 120
    /// How long that has to bring one.
    static let checkFor: Double = 120
    /// A gap this long between looks means iOS had suspended the app, so the wait for a fix starts again.
    static let suspendedAfter: Double = 60

    private(set) var state: State = .working
    private var lastFix: Double
    private var lastLook: Double
    private var checkingSince: Double?

    init(now: Double) {
        lastFix = now
        lastLook = now
    }

    /// `latestFix`: when the newest fix was taken, which can be well before it was handed over.
    mutating func look(now: Double, latestFix: Double?, isAllowed: Bool) {
        let gap = now - lastLook
        lastLook = now
        lastFix = max(lastFix, latestFix ?? 0)
        guard isAllowed else { return state = .refused }
        if now - lastFix < Self.checkAfter {
            checkingSince = nil
            state = .working
        } else if let since = checkingSince, gap < Self.suspendedAfter {
            if now - since >= Self.checkFor { state = .lost }
        } else {
            checkingSince = now
            if state != .lost { state = .checking }
        }
    }
}

extension LocationHealth.State {
    /// The ETA may be worked out from the last fix, and the Worker told that the trip is still going.
    var isWorking: Bool { self == .working }

    /// On the trip's card. A train's times come from the Worker, so there only noticing the arrival needs location.
    func note(isTrain: Bool) -> String? {
        switch self {
        case .working, .checking: nil
        case .refused where isTrain:
            "Location is off for \(Config.appName), so arrival isn't detected. Tap I've arrived when you get there."
        case .lost where isTrain: nil
        case .lost:
            "Can't find where you are, so the others still have your last estimate. It carries on by itself once you can be found."
        case .refused:
            "Location is off for \(Config.appName), so the others still have your last estimate. Turn it on in Settings, or tap I've arrived when you get there."
        }
    }

    /// The same on the Lock Screen, in one line.
    func line(isTrain: Bool) -> String? {
        switch self {
        case .working, .checking: nil
        case .lost: isTrain ? nil : "No location: not updating"
        case .refused: isTrain ? "Location off: tap when you arrive" : "Location off: not updating"
        }
    }
}
