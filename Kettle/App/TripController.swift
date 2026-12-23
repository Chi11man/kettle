import Foundation
import Observation

/// This phone's trip: start, keep the ETA fresh, tell the Worker the window when it changes, arrive, cancel.
/// Only the destination's name, the mode and two times ever leave the phone.
@MainActor @Observable
final class TripController {
    enum Phase: Equatable {
        case idle
        case starting
        case active(ActiveTrip)
    }

    private(set) var phase: Phase = .idle
    /// Shown as an alert by the household screen.
    var errorMessage: String?
    /// The last trip's end, e.g. "Arrived at Home 18:52": shown until the next trip.
    private(set) var lastFinish: String?
    /// Precise Location is off for Two Sugars: arrival can't be detected automatically.
    private(set) var preciseLocationOff = false

    @ObservationIgnored private let session: Session
    @ObservationIgnored private let feed = LocationFeed()
    @ObservationIgnored private let store = ActiveTripStore.onThisPhone
    @ObservationIgnored private var recomputing = false
    @ObservationIgnored private var finishing = false
    @ObservationIgnored private var arrival: ArrivalCheck?

    init(session: Session) {
        self.session = session
        feed.onFix = { [weak self] fix in self?.received(fix) }
        // Carry on with a trip that was under way when the app was last closed (not older than the Worker's limit).
        if let saved = store.load(), Date().timeIntervalSince1970 - saved.startedAt < 6 * 3600 {
            phase = .active(saved)
            feed.start(mode: saved.mode)
        } else {
            store.clear()
        }
    }

    var activeTrip: ActiveTrip? {
        if case .active(let trip) = phase { return trip }
        return nil
    }

    // MARK: Start

    func start(to destination: Destination, mode: TravelMode) async {
        guard phase == .idle, let api = session.tripAPI() else { return }
        phase = .starting
        lastFinish = nil
        arrival = nil
        do {
            guard await feed.requestPermission() else { throw TripProblem.noPermission }
            preciseLocationOff = !feed.isPrecise
            feed.start(mode: mode)
            guard let here = await feed.currentFix(timeout: 20) else { throw TripProblem.noFix }
            guard let seconds = await JourneyTime.seconds(from: here.coordinate, to: destination.coordinate, mode: mode)
            else { throw TripProblem.noRoute(mode) }
            let now = Date().timeIntervalSince1970
            var trip = ActiveTrip(destination: destination, mode: mode, startedAt: now, eta: now + seconds,
                                  etaComputedAt: now, etaComputedFrom: here.coordinate, sentWindow: nil)
            let window = trip.window(now: now)
            _ = try await api.sendTrip(destinationName: destination.name, mode: mode, window: window)
            trip.sentWindow = window
            store.save(trip)
            phase = .active(trip)
            await session.refreshTrips()
        } catch {
            feed.stop()
            phase = .idle
            report(error)
        }
    }

    // MARK: Under way

    private func received(_ fix: LocationFix) {
        guard let trip = activeTrip else { return }
        feed.use(TripRules.precision(trip, at: fix))
        var check = arrival ?? ArrivalCheck(trip: trip)
        let step = check.observe(fix)
        arrival = check
        if case .askETA(let from) = step {
            confirmArrival(from: from, trip: trip)
            return
        }
        guard !recomputing, TripRules.shouldRecompute(trip, at: fix) else { return }
        recomputing = true
        Task {
            defer { recomputing = false }
            let seconds = await JourneyTime.seconds(from: fix.coordinate, to: trip.destination.coordinate, mode: trip.mode)
            guard var current = activeTrip else { return }
            let now = Date().timeIntervalSince1970
            if let seconds { current.eta = now + seconds }
            // No answer (e.g. transit data missing): keep the last ETA; its window still narrows with time.
            current.etaComputedAt = now
            current.etaComputedFrom = fix.coordinate
            await sendIfChanged(current, now: now)
        }
    }

    /// Settled inside the radius: arrived only if MapKit agrees under a minute of the journey is left. Catches
    /// the street behind the destination, close in a straight line but minutes away on foot.
    private func confirmArrival(from: Coordinate, trip: ActiveTrip) {
        Task {
            let seconds = await JourneyTime.seconds(from: from, to: trip.destination.coordinate,
                                                    mode: ArrivalRules.etaMode(for: trip.mode))
            guard ArrivalRules.etaConfirms(seconds), activeTrip?.startedAt == trip.startedAt, // same trip, still going
                  arrival?.isInside == true else { return }
            await finish(arrived: true)
        }
    }

    private func sendIfChanged(_ trip: ActiveTrip, now: Double) async {
        var trip = trip
        let window = trip.window(now: now)
        if TripRules.needsSending(window, lastSent: trip.sentWindow), let api = session.tripAPI() {
            do {
                _ = try await api.sendTrip(destinationName: trip.destination.name, mode: trip.mode, window: window)
                trip.sentWindow = window
            } catch APIError.unauthorised {
                stopLocally()
                session.signedOutElsewhere()
                return
            } catch {
                // Offline or refused: sentWindow is unchanged, so the next recompute tries again.
            }
        }
        guard activeTrip != nil else { return } // cancelled or arrived meanwhile
        store.save(trip)
        phase = .active(trip)
    }

    // MARK: Finish

    /// "I've arrived" (or automatic, near the destination).
    func arrive() async { await finish(arrived: true) }

    func cancel() async { await finish(arrived: false) }

    private func finish(arrived: Bool) async {
        guard let trip = activeTrip, !finishing, let api = session.tripAPI() else { return }
        finishing = true
        defer { finishing = false }
        do {
            if arrived { try await api.arrived() } else { try await api.cancelTrip() }
        } catch APIError.unauthorised {
            session.signedOutElsewhere()
        } catch {
            // Keep the trip so the others aren't told something stale; automatic arrival retries within 30 s.
            errorMessage = arrived
                ? "Couldn't tell the others you've arrived. \(error.localizedDescription)"
                : "Couldn't cancel the trip. \(error.localizedDescription)"
            return
        }
        stopLocally()
        let at = TripMath.formatTime(Date().timeIntervalSince1970)
        lastFinish = arrived ? "Arrived at \(trip.destination.name) \(at)" : "Trip to \(trip.destination.name) cancelled"
        await session.refreshTrips()
    }

    /// Ends the trip on this phone only (signed out, left the household).
    func stopLocally() {
        feed.stop()
        arrival = nil
        store.clear()
        phase = .idle
    }

    private func report(_ error: any Error) {
        if case APIError.unauthorised = error { session.signedOutElsewhere() }
        errorMessage = error.localizedDescription
    }
}

enum TripProblem: LocalizedError {
    case noPermission, noFix, noRoute(TravelMode)

    var errorDescription: String? {
        switch self {
        case .noPermission:
            "\(Config.appName) needs your location during a trip. Allow it in Settings → \(Config.appName) → Location."
        case .noFix:
            "Couldn't find where you are. Try again in a moment, ideally outdoors."
        case .noRoute(let mode):
            mode == .transit
                ? "Apple Maps has no public transport times for this journey. Try Drive or Walk."
                : "Apple Maps couldn't work out this journey. Check the destination and your connection."
        }
    }
}
