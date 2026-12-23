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
        /// On a train the Worker is following.
        case train(TrainTrip)
    }

    private(set) var phase: Phase = .idle
    /// Shown as an alert by the household screen.
    var errorMessage: String?
    /// That message is about location being refused, which only Settings can change: iOS asks once.
    private(set) var needsLocationSetting = false
    /// The last trip's end, e.g. "Arrived at Home 18:52": shown until the next trip.
    private(set) var lastFinish: String?
    /// Precise Location is off for Two Sugars: arrival can't be detected automatically.
    private(set) var preciseLocationOff = false

    /// "Open in Google Maps?": asked once, when a trip has just started.
    var navigationOffer: NavigationApp?
    /// The navigation app didn't open. Shown on the trip, which carries on.
    private(set) var navigationProblem: String?

    @ObservationIgnored private let session: Session
    @ObservationIgnored private let feed = LocationFeed()
    @ObservationIgnored private let store = ActiveTripStore.onThisPhone
    @ObservationIgnored private var recomputing = false
    @ObservationIgnored private var finishing = false
    @ObservationIgnored private var arrival: ArrivalCheck?
    @ObservationIgnored private let trainStore = TrainTripStore.onThisPhone
    @ObservationIgnored private var trainWatch: Task<Void, Never>?
    @ObservationIgnored private var lookingCloser = false

    init(session: Session) {
        self.session = session
        feed.onFix = { [weak self] fix in self?.received(fix) }
        // Carry on with a trip that was under way when the app was last closed (not older than the Worker's limit).
        if let saved = store.load(), Date().timeIntervalSince1970 - saved.startedAt < 6 * 3600 {
            phase = .active(saved)
            feed.start(mode: saved.mode)
        } else {
            store.clear()
            if let train = trainStore.load() { begin(train) }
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
            // Only now that the others can see the trip: Two Sugars may not be on screen again.
            navigationOffer = Navigator.chosen.offer(for: mode, installed: Navigator.installed)
            await session.refreshTrips()
        } catch {
            feed.stop()
            phase = .idle
            report(error)
        }
    }

    // MARK: Navigation

    /// Opens directions for this trip (for a train, its last leg), in `offered` or the app chosen in settings.
    /// The trip carries on whatever happens.
    func navigate(with offered: NavigationApp? = nil) async {
        let destination: Destination
        let mode: TravelMode
        switch phase {
        case .active(let trip): (destination, mode) = (trip.destination, trip.mode)
        case .train(let trip):
            guard let leg = trip.finalLeg else { return }
            (destination, mode) = (leg.place, leg.mode)
        case .idle, .starting: return
        }
        guard let app = offered ?? Navigator.chosen.forButton(mode: mode, installed: Navigator.installed) else { return }
        navigationProblem = nil
        guard await !Navigator.open(app, to: destination.coordinate, mode: mode), phase != .idle else { return }
        navigationProblem = "\(app.label) didn't open. Your trip is still running."
    }

    // MARK: Trains

    /// The Worker follows the train from here. Location is used only with a final leg, to see the traveller home.
    func start(train choice: TrainChoice) async {
        guard phase == .idle, let api = session.tripAPI() else { return }
        phase = .starting
        lastFinish = nil
        do {
            if choice.finalLeg != nil {
                guard await feed.requestPermission() else { throw TripProblem.noPermission }
                preciseLocationOff = !feed.isPrecise
            }
            begin(TrainTrip(try await api.startTrain(choice), finalLeg: choice.finalLeg))
            await session.refreshTrips()
        } catch {
            phase = .idle
            report(error)
        }
    }

    /// Testing: a made-up train (the server must allow it).
    func startReplay(_ scenario: ReplayScenario) async {
        guard phase == .idle, let api = session.tripAPI() else { return }
        phase = .starting
        lastFinish = nil
        do {
            begin(TrainTrip(try await api.startReplay(scenario), finalLeg: nil))
            await session.refreshTrips()
        } catch {
            phase = .idle
            report(error)
        }
    }

    private func begin(_ trip: TrainTrip) {
        arrival = nil
        lookingCloser = false
        phase = .train(trip)
        trainStore.save(trip)
        if let leg = trip.finalLeg {
            feed.start(mode: .train)
            feed.use(.far)
            arrival = ArrivalCheck(destination: leg.place.coordinate, mode: leg.mode)
        }
        // While the app is running (in the background too, with a final leg): notice when the trip is over, so
        // location never outlives it.
        trainWatch?.cancel()
        trainWatch = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(60))
                guard !Task.isCancelled, let self else { return }
                await self.session.refreshTrips()
                self.syncTrain()
                self.lookCloserIfDue()
            }
        }
    }

    /// Takes the train trip's latest from the household's trips.
    func syncTrain() {
        guard case .train(let trip) = phase, !finishing else { return }
        switch trip.update(from: session.trips, loadedAt: session.tripsLoadedAt) {
        case .keep: break
        case .changed(let latest):
            phase = .train(latest)
            trainStore.save(latest)
        case .finished(let message):
            stopLocally()
            lastFinish = message
        }
    }

    /// The train is due in: from here on, a short walk matters. The coarse setting reports only every kilometre,
    /// so waiting for its next fix could miss the whole final leg.
    private func lookCloserIfDue() {
        guard case .train(let trip) = phase, trip.finalLeg != nil, !lookingCloser,
              trip.arrivalCounts(at: Date().timeIntervalSince1970) else { return }
        lookingCloser = true
        feed.use(.low)
    }

    private func receivedOnTrain(_ fix: LocationFix, trip: TrainTrip) {
        guard let leg = trip.finalLeg else { return }
        // Before the train is due in, nothing finer is needed: the front door doesn't count yet.
        guard trip.arrivalCounts(at: fix.time) else { return feed.use(.far) }
        feed.use(TripRules.precision(leg, at: fix))
        guard var check = arrival else { return }
        let step = check.observe(fix)
        arrival = check
        guard case .askETA(let from) = step else { return }
        Task {
            let seconds = await JourneyTime.seconds(from: from, to: leg.place.coordinate, mode: ArrivalRules.etaMode(for: leg.mode))
            guard ArrivalRules.etaConfirms(seconds), case .train(let current) = phase, current.leftAt == trip.leftAt,
                  arrival?.isInside == true else { return }
            await finish(arrived: true)
        }
    }

    // MARK: Under way

    private func received(_ fix: LocationFix) {
        if case .train(let trip) = phase { return receivedOnTrain(fix, trip: trip) }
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
        let name: String
        switch phase {
        case .active(let trip): name = trip.destination.name
        case .train(let trip): name = trip.destinationName
        case .idle, .starting: return
        }
        guard !finishing, let api = session.tripAPI() else { return }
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
        lastFinish = arrived ? "Arrived at \(name) \(at)" : "Trip to \(name) cancelled"
        await session.refreshTrips()
    }

    /// Ends the trip on this phone only (signed out, left the household).
    func stopLocally() {
        feed.stop()
        arrival = nil
        store.clear()
        trainStore.clear()
        trainWatch?.cancel()
        trainWatch = nil
        navigationOffer = nil
        navigationProblem = nil
        phase = .idle
    }

    private func report(_ error: any Error) {
        if case APIError.unauthorised = error { session.signedOutElsewhere() }
        if case TripProblem.noPermission = error { needsLocationSetting = true } else { needsLocationSetting = false }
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
