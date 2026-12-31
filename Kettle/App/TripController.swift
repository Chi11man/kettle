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
    /// Shown as an alert by the main screen.
    var errorMessage: String?
    /// That message is about location being refused, which only Settings can change: iOS asks once.
    private(set) var needsLocationSetting = false
    /// The last trip's end, e.g. "Arrived at Home 18:52": shown until the next trip.
    private(set) var lastFinish: String?
    /// Precise Location is off for Two Sugars: arrival can't be detected automatically.
    private(set) var preciseLocationOff = false

    /// Whether location is still working. nil: this trip doesn't use it.
    private(set) var location: LocationHealth.State?
    @ObservationIgnored private var locationHealth: LocationHealth? { didSet { if location != locationHealth?.state { location = locationHealth?.state } } }

    /// Whether each of the others has been sent this trip.
    private(set) var watchers: [Watcher] = []

    /// "Open in Google Maps?": asked once, when a trip has just started.
    var navigationOffer: NavigationApp?
    /// The navigation app didn't open. Shown on the trip, which carries on.
    private(set) var navigationProblem: String?

    @ObservationIgnored private let session: Session
    @ObservationIgnored private let feed = LocationFeed()
    @ObservationIgnored private let store = ActiveTripStore.onThisPhone
    @ObservationIgnored private var recomputing = false
    /// Any update on its way to the Worker, which the end of the trip has to wait for.
    @ObservationIgnored private let updates = UpdateInFlight()
    @ObservationIgnored private var finishing = false
    @ObservationIgnored private var arrival: ArrivalCheck?
    @ObservationIgnored private let trainStore = TrainTripStore.onThisPhone
    /// Runs for as long as there's a trip: see `watch()`.
    @ObservationIgnored private var watcher: Task<Void, Never>?
    @ObservationIgnored private var unsentExtension: (trip: Double, until: Double)?
    /// Whether the Live Activity last offered "Yes, still going".
    @ObservationIgnored private var shownAsking: Bool?
    @ObservationIgnored private var sentTo: (trip: Double, answers: [SentTo])?
    @ObservationIgnored private let myActivity = MyTripActivity()
    @ObservationIgnored private let stillHeading = StillHeadingAlert()
    @ObservationIgnored private let log = TripLog.shared
    @ObservationIgnored private var lookingCloser = false
    /// The last trip that ended by itself, for a "Yes, still going" tapped too late.
    @ObservationIgnored private var expired: (trip: Double, end: TripEnd)?

    init(session: Session) {
        self.session = session
        feed.onFix = { [weak self] fix in self?.received(fix) }
        feed.onPermission = { [weak self] in
            guard let self, self.locationHealth != nil else { return }
            if self.feed.isAllowed { self.feed.resume() }
            self.checkLocation()
        }
        TripNotificationDelegate.onTap = { [weak self] button, trip in await self?.press(button, trip: trip) }
        #if os(iOS)
        TripIntentHandler.arrived = { [weak self] trip in await self?.press(.arrived, trip: trip) }
        TripIntentHandler.stillGoing = { [weak self] trip in await self?.press(.stillGoing, trip: trip) }
        TripIntentHandler.end = { [weak self] trip in await self?.press(.end, trip: trip) }
        #endif
        // Carry on with a trip that was under way when the app was last closed, but never one past its hard end:
        // `endIfExpired` clears it before location is turned on.
        if let saved = store.load() {
            phase = .active(saved)
            if !endIfExpired() {
                feed.start(mode: saved.mode)
                locationHealth = LocationHealth(now: Date().timeIntervalSince1970)
                watch()
                present()
            }
        } else if let train = trainStore.load() {
            phase = .train(train)
            if !endIfExpired() { begin(train) }
        } else {
            myActivity.end() // left behind if the app was closed while a trip was ending
            stillHeading.clear()
        }
    }

    var activeTrip: ActiveTrip? {
        if case .active(let trip) = phase { return trip }
        return nil
    }

    /// "I've arrived" or "End trip", waiting for a connection.
    var savedFinish: SavedFinish? {
        switch phase {
        case .active(let trip): trip.savedFinish
        case .train(let trip): trip.savedFinish
        case .idle, .starting: nil
        }
    }

    // MARK: The hard end

    /// The current trip, whichever kind: what identifies it, where to, and when it ends by itself.
    private var current: (id: Double, place: String, end: TripEnd)? {
        switch phase {
        case .active(let trip): (trip.id, trip.destination.name, trip.end)
        case .train(let trip): (trip.leftAt, trip.destinationName, trip.end)
        case .idle, .starting: nil
        }
    }

    /// Checked before anything else happens to a trip: on launch, on every fix and tick, and when the app comes back.
    /// iOS can hold a suspended app for a day and then hand it a location, so time may have jumped.
    /// The Worker ends its side by the same rule, so there's nothing to send.
    @discardableResult
    private func endIfExpired() -> Bool {
        let now = Date().timeIntervalSince1970
        guard let current, now >= current.end.expiresAt else { return false }
        endedByItself(place: current.place, why: "expired")
        return true
    }

    private func endedByItself(place: String, why: String) {
        log.add("trip ended: \(why)")
        expired = current.map { ($0.id, $0.end) }
        stopLocally(showing: .expired(destinationName: place, now: Date().timeIntervalSince1970))
        lastFinish = "Trip to \(place) ended"
    }

    /// While there's a trip: every few seconds, is it over, and is the ETA due a fresh look? A location trip keeps the
    /// app running with the phone locked. For a train, once a minute: the Worker does the following.
    private func watch() {
        watcher?.cancel()
        watcher = Task { [weak self] in
            var lastTrainCheck = Date().timeIntervalSince1970
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(TripRules.tick))
                guard !Task.isCancelled, let self, !self.endIfExpired() else { return }
                let now = Date().timeIntervalSince1970
                self.checkLocation()
                // In a task of its own: the end of the trip cancels this one.
                await Task { await self.sendSavedFinish() }.value
                guard !Task.isCancelled else { return }
                await self.sendExtension()
                if self.current?.end.isAsking(now: now) != self.shownAsking { self.present() }
                if case .train = self.phase {
                    guard now - lastTrainCheck >= 60 else { continue }
                    lastTrainCheck = now
                    await self.session.refreshTrips()
                    self.refreshed()
                    self.lookCloserIfDue()
                } else {
                    self.recomputeIfDue()
                }
            }
        }
    }

    /// Is location still working? Looked at every tick, on every fix, and when permission changes.
    private func checkLocation() {
        guard var health = locationHealth else { return }
        let before = health.state
        health.look(now: Date().timeIntervalSince1970, latestFix: feed.latest?.time, isAllowed: feed.isAllowed)
        locationHealth = health
        guard health.state != before else { return }
        // On a train location runs at its coarsest and reports only every kilometre, so silence says nothing there.
        if case .active = phase, health.state == .checking { feed.lookAgain() }
        log.add("location: \(health.state)")
        present()
    }

    /// Only a drive, walk or transit trip is worked out from here.
    private var isOnTrain: Bool {
        if case .train = phase { return true }
        return false
    }

    /// Why the others aren't getting anything newer, for the trip's card.
    var locationNote: String? { location?.note(isTrain: isOnTrain) }

    /// The app is on screen again.
    func wake() {
        guard !endIfExpired() else { return }
        if savedFinish != nil { Task { await sendSavedFinish() } }
        switch phase {
        case .active:
            feed.resume()
            checkLocation()
            present()
            recomputeIfDue()
        case .train(let trip):
            if trip.finalLeg != nil { feed.resume() }
            checkLocation()
            present()
        case .idle, .starting: break
        }
    }

    /// Puts the trip as it stands on this phone's Lock Screen, and the question for the end of its window in place.
    /// A train with no last leg has neither: its trip follows the train alone, with this app asleep, so they'd go out of
    /// date; the Worker ends it when the train gets in.
    private func present() {
        let now = Date().timeIntervalSince1970
        guard let current else { return }
        let asking = current.end.isAsking(now: now)
        shownAsking = asking
        let state = { MyTripState(trip: $0, sentLine: Watcher.line(self.watchers), isAsking: asking, warning: self.location?.line(isTrain: self.isOnTrain)) }
        switch phase {
        case .active(let trip):
            myActivity.show(state(trip.liveState), mode: trip.mode, trip: trip.id)
            stillHeading.schedule(place: trip.destination.name, trip: trip.id, end: current.end, now: now)
        case .train(let trip) where trip.finalLeg != nil:
            myActivity.show(state(trip.liveState), mode: .train, trip: trip.leftAt)
            stillHeading.schedule(place: trip.destinationName, trip: trip.leftAt, end: current.end, now: now)
        case .train, .idle, .starting: break
        }
    }

    /// "Yes, still going": the trip stays open for the journey time left, plus 45 minutes, up to its cap. The window is
    /// left alone, so the standing-still rules carry on as they were.
    func stillGoing() async {
        guard !endIfExpired(), let asked = current, asked.end.canExtend else { return }
        let remaining = await journeyLeft()
        guard !endIfExpired(), let current, current.id == asked.id else { return }
        let until = current.end.extended(now: Date().timeIntervalSince1970, remaining: remaining)
        switch phase {
        case .active(var trip):
            trip.extendedUntil = until
            trip.savedFinish = nil // the latest tap counts
            store.save(trip)
            phase = .active(trip)
        case .train(var trip):
            trip.extendedUntil = until
            trip.savedFinish = nil
            trainStore.save(trip)
            phase = .train(trip)
        case .idle, .starting: return
        }
        log.add("still going: open until \(TripMath.formatTime(until))")
        unsentExtension = (current.id, until)
        present()
        // A new window on its way to the Worker goes first: each rewrites the trip there.
        for _ in 0..<50 where recomputing { try? await Task.sleep(for: .milliseconds(200)) }
        await sendExtension()
    }

    /// Seconds left of the journey from here: a fresh answer if there is one, or what the last ETA says.
    private func journeyLeft() async -> Double {
        let now = Date().timeIntervalSince1970
        switch phase {
        case .active(let trip):
            // Not from where they were before location went.
            guard location?.isWorking == true else { return max(0, trip.eta - now) }
            let from = feed.latest?.coordinate ?? trip.etaComputedFrom
            return await JourneyTime.seconds(from: from, to: trip.destination.coordinate, mode: trip.mode) ?? max(0, trip.eta - now)
        case .train(let trip):
            // Off the train, it's the last leg from here; until then, the Worker's times.
            if trip.arrivalCounts(at: now), location?.isWorking == true, let leg = trip.finalLeg, let here = feed.latest?.coordinate,
               let seconds = await JourneyTime.seconds(from: here, to: leg.place.coordinate, mode: ArrivalRules.etaMode(for: leg.mode)) {
                return seconds
            }
            return max(0, (trip.etaLate ?? now) - now)
        case .idle, .starting: return 0
        }
    }

    /// Tells the Worker about an extension. If it can't be reached, `watch` tries again.
    private func sendExtension() async {
        guard let (trip, until) = unsentExtension, !recomputing, !finishing, let api = session.tripAPI() else { return }
        guard current?.id == trip else { return unsentExtension = nil }
        recomputing = true // no new window meanwhile
        defer { recomputing = false }
        do {
            try await updates.send { try await api.extendTrip(leftAt: trip, until: until) }
            log.add("extension sent")
            if unsentExtension?.until == until { unsentExtension = nil }
        } catch APIError.tripEnded {
            unsentExtension = nil
            guard let current, current.id == trip, !finishing else { return }
            endedByItself(place: current.place, why: "the server says it's over")
        } catch {
            log.add("couldn't send the extension")
            if !PushRetry.isWorthRetrying(error) { unsentExtension = nil }
        }
    }

    /// The trips have just been loaded.
    func refreshed() {
        syncTrain()
        syncGroups()
        if updateWatchers() { present() }
    }

    /// True if anything changed.
    @discardableResult
    private func updateWatchers() -> Bool {
        var latest: [Watcher] = []
        if let id = current?.id, case .signedIn(let me) = session.phase {
            if let mine = session.trips.first(where: { $0.mine == true && $0.leftAt == id }) {
                noteSent(mine)
                if let ids = mine.watchers { keepWatchers(ids) }
            }
            latest = Watcher.list(others: me.others(in: sharedWith ?? []), audience: watcherIds,
                                  sentTo: sentTo?.trip == id ? sentTo?.answers ?? [] : [])
        }
        guard latest != watchers else { return false }
        watchers = latest
        return true
    }

    /// The groups the trip under way is shared with. nil: no trip.
    var sharedWith: [String]? {
        switch phase {
        case .active(let trip): trip.groupIds ?? []
        case .train(let trip): trip.groupIds ?? []
        case .idle, .starting: nil
        }
    }

    private func keepGroups(_ ids: [String]) {
        switch phase {
        case .active(var trip):
            guard trip.groupIds != ids else { return }
            trip.groupIds = ids
            store.save(trip)
            phase = .active(trip)
        case .train(var trip):
            guard trip.groupIds != ids else { return }
            trip.groupIds = ids
            trainStore.save(trip)
            phase = .train(trip)
        case .idle, .starting: break
        }
    }

    /// The people the trip under way is for. nil: not known.
    private var watcherIds: [String]? {
        switch phase {
        case .active(let trip): trip.watcherIds
        case .train(let trip): trip.watcherIds
        case .idle, .starting: nil
        }
    }

    private func keepWatchers(_ ids: [String]) {
        guard watcherIds != ids else { return }
        switch phase {
        case .active(var trip):
            trip.watcherIds = ids
            store.save(trip)
            phase = .active(trip)
        case .train(var trip):
            trip.watcherIds = ids
            trainStore.save(trip)
            phase = .train(trip)
        case .idle, .starting: break
        }
    }

    /// The groups as the Worker has them: the person may have left one on another phone.
    private func syncGroups() {
        guard let id = current?.id, let ids = session.trips.first(where: { $0.mine == true && $0.leftAt == id })?.groupIds else { return }
        // A list from a moment ago can still have a group this person has just left.
        guard case .signedIn(let me) = session.phase else { return }
        let still = me.groups(ids).map(\.id)
        if !still.isEmpty { keepGroups(still) } // none: the trip is about to end, which `left` or the Worker sees to
    }

    /// This person has left a group. The Worker has stopped sharing the trip with it, and ended the trip if that was the
    /// only one.
    func left(group id: String) {
        guard let place = current?.place, let shared = sharedWith, shared.contains(id) else { return }
        let rest = shared.filter { $0 != id }
        guard rest.isEmpty else {
            keepGroups(rest)
            if updateWatchers() { present() }
            return
        }
        stopLocally()
        lastFinish = "Trip to \(place) ended"
    }

    /// Keeps what the Worker says about who has been sent this person's trip.
    private func noteSent(_ trip: SharedTrip) {
        guard let answers = trip.sentTo else { return }
        sentTo = (trip.leftAt, SentTo.merged(sentTo?.trip == trip.leftAt ? sentTo?.answers ?? [] : [], with: answers))
    }

    /// Just after Go: the answer normally says who has been sent the trip. If anyone's missing, look again for a while.
    private func followSending() {
        guard let id = current?.id else { return }
        updateWatchers()
        Task { [weak self] in
            for seconds in Watcher.rechecks {
                guard let self, self.current?.id == id, self.watchers.contains(where: { $0.status == .sending }) else { return }
                try? await Task.sleep(for: .seconds(seconds))
                await self.session.refreshTrips()
                self.refreshed()
            }
        }
    }

    /// A button on the Live Activity or the notification. Only ever acts on the trip it was shown for.
    private func press(_ button: TripButton, trip: Double) async {
        await withBackgroundTime("Trip button") {
            if button == .stillGoing { self.sayIfAtLimit(trip) }
            if self.current?.id == trip {
                switch button {
                case .arrived: await self.arrive()
                case .end: await self.cancel()
                case .stillGoing: await self.stillGoing()
                }
            } else if self.current == nil {
                self.myActivity.end()
            }
            await self.myActivity.settled()
        }
    }

    /// An old question still offers "Yes, still going" after the trip has reached its cap: say why it does nothing.
    private func sayIfAtLimit(_ trip: Double) {
        let end = current?.id == trip ? current?.end : expired?.trip == trip ? expired?.end : nil
        guard let end, end.isAtLimit(now: Date().timeIntervalSince1970) else { return }
        log.add("still going: too late, the trip is at its limit")
        stillHeading.sayLimitReached()
    }

    // MARK: Start

    /// Whether Apple Maps has a route, asked when Go is tapped and before anything starts or is sent: many places have no
    /// cycling routes, so New trip stays open to pick another way. nil: it has one. Uses one location fix.
    func problem(goingTo destination: Destination, by mode: TravelMode) async -> String? {
        let feed = LocationFeed()
        guard await feed.requestPermission() else { return TripProblem.noPermission.errorDescription }
        guard let here = await feed.singleFix(timeout: 20) else { return TripProblem.noFix.errorDescription }
        return await JourneyTime.answer(from: here.coordinate, to: destination.coordinate, mode: mode).problem(for: mode)
    }

    func start(to destination: Destination, mode: TravelMode, sharingWith groupIds: [String]) async {
        guard phase == .idle, let api = session.tripAPI() else { return }
        phase = .starting
        lastFinish = nil
        arrival = nil
        do {
            guard await feed.requestPermission() else { throw TripProblem.noPermission }
            preciseLocationOff = !feed.isPrecise
            feed.start(mode: mode)
            guard let here = await feed.currentFix(timeout: 20) else { throw TripProblem.noFix }
            let answer = await JourneyTime.answer(from: here.coordinate, to: destination.coordinate, mode: mode)
            guard let seconds = answer.seconds else { throw TripProblem.noRoute(mode, answer) }
            let now = Date().timeIntervalSince1970
            var trip = ActiveTrip(destination: destination, mode: mode, startedAt: now, eta: now + seconds,
                                  etaComputedAt: now, etaComputedFrom: here.coordinate, sentWindow: nil)
            let window = trip.window(now: now)
            await finishSettled()
            let shared = try await api.sendTrip(.start(groupIds: groupIds), destinationName: destination.name, mode: mode, window: window)
            trip.started(leftAt: shared.leftAt, window: window)
            trip.groupIds = shared.groupIds ?? groupIds
            trip.watcherIds = shared.watchers
            noteSent(shared)
            store.save(trip)
            phase = .active(trip)
            locationHealth = LocationHealth(now: now)
            log.add("started: \(mode.rawValue), \(Self.minutes(seconds)) min to go")
            watch()
            followSending()
            present()
            // Only now that the others can see the trip: Two Sugars may not be on screen again.
            navigationOffer = Navigator.chosen.offer(for: mode, installed: Navigator.installed)
            await session.refreshTrips()
        } catch {
            feed.stop()
            phase = .idle
            report(error)
        }
    }

    /// An "I've arrived" or "End trip" for the last trip may still be on its way (it can expire meanwhile): it must
    /// reach the Worker before a new trip does.
    private func finishSettled() async {
        while finishing { try? await Task.sleep(for: .milliseconds(200)) } // ends with the request, which times out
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
    func start(train choice: TrainChoice, sharingWith groupIds: [String]) async {
        guard phase == .idle, let api = session.tripAPI() else { return }
        phase = .starting
        lastFinish = nil
        do {
            if choice.finalLeg != nil {
                guard await feed.requestPermission() else { throw TripProblem.noPermission }
                preciseLocationOff = !feed.isPrecise
            }
            await finishSettled()
            let shared = try await api.startTrain(choice, groupIds: groupIds)
            noteSent(shared)
            begin(TrainTrip(shared, finalLeg: choice.finalLeg))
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
            let shared = try await api.startReplay(scenario)
            noteSent(shared)
            begin(TrainTrip(shared, finalLeg: nil))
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
            locationHealth = LocationHealth(now: Date().timeIntervalSince1970)
            arrival = ArrivalCheck(destination: leg.place.coordinate, mode: leg.mode)
        }
        // While the app is running (in the background too, with a final leg): notice when the trip is over, so
        // location never outlives it.
        watch()
        followSending()
        present()
    }

    /// Takes the train trip's latest from the trips just loaded.
    func syncTrain() {
        guard case .train(let trip) = phase, !finishing else { return }
        switch trip.update(from: session.trips, unreadable: session.unreadableTrips, loadedAt: session.tripsLoadedAt) {
        case .keep: break
        case .changed(let latest):
            phase = .train(latest)
            trainStore.save(latest)
            present()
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
        guard let leg = trip.finalLeg, trip.savedFinish == nil else { return }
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
            await finish(.arrived)
        }
    }

    // MARK: Under way

    private func received(_ fix: LocationFix) {
        guard !endIfExpired() else { return }
        if phase == .idle { return feed.stop() } // no trip, no location
        checkLocation()
        if case .train(let trip) = phase { return receivedOnTrain(fix, trip: trip) }
        guard let trip = activeTrip else { return }
        feed.use(TripRules.precision(trip, at: fix))
        guard trip.savedFinish == nil else { return } // over for the traveller: only sending it is left
        var check = arrival ?? ArrivalCheck(trip: trip)
        let step = check.observe(fix)
        arrival = check
        if case .askETA(let from) = step {
            confirmArrival(from: from, trip: trip)
            return
        }
        recomputeIfDue()
    }

    /// A fresh ETA if the last is due one, whether or not the phone has moved: traffic changes while it stands still. Never
    /// from an old position: with location lost there's no new ETA, and no "still here" either.
    private func recomputeIfDue() {
        guard location?.isWorking == true, let trip = activeTrip, trip.savedFinish == nil, !recomputing, !finishing,
              TripRules.shouldRecompute(trip, now: Date().timeIntervalSince1970) else { return }
        recomputing = true
        let from = feed.latest?.coordinate ?? trip.etaComputedFrom
        Task {
            defer { recomputing = false }
            let seconds = await JourneyTime.seconds(from: from, to: trip.destination.coordinate, mode: trip.mode)
            // Over, or another trip by now. iOS may have suspended the app while it waited, so the clock is checked again.
            // Being ended: nothing more is sent about it but the end.
            guard !endIfExpired(), !finishing, var current = activeTrip, current.id == trip.id else { return }
            let now = Date().timeIntervalSince1970
            // No answer (e.g. transit data missing): keep the last ETA; its window still narrows with time.
            current.recalculated(seconds: seconds, from: from, now: now)
            let still = Int((now - (current.movedAt ?? current.startedAt)) / 60)
            log.add("recalculated: \(seconds.map { "\(Self.minutes($0)) min to go" } ?? "no answer, ETA kept")"
                + (still >= 2 ? ", still for \(still) min" : ""))
            await sendIfChanged(current, now: now)
        }
    }

    private static func minutes(_ seconds: Double) -> Int { Int((seconds / 60).rounded()) }

    /// Settled inside the radius: arrived only if MapKit agrees under a minute of the journey is left. Catches
    /// the street behind the destination, close in a straight line but minutes away on foot.
    private func confirmArrival(from: Coordinate, trip: ActiveTrip) {
        Task {
            let seconds = await JourneyTime.seconds(from: from, to: trip.destination.coordinate,
                                                    mode: ArrivalRules.etaMode(for: trip.mode))
            guard ArrivalRules.etaConfirms(seconds), activeTrip?.id == trip.id, // same trip, still going
                  arrival?.isInside == true else { return }
            await finish(.arrived)
        }
    }

    private func sendIfChanged(_ trip: ActiveTrip, now: Double) async {
        var trip = trip
        let window = trip.window(now: now)
        if !TripRules.needsSending(window, for: trip, now: now) {
            log.add("window unchanged: nothing to send")
        } else if let api = session.tripAPI() {
            let shown = TripMath.formatWindow(etaEarly: window.etaEarly, etaLate: window.etaLate) ?? "–"
            do {
                let sending = trip
                try await updates.send {
                    _ = try await api.sendTrip(.update(leftAt: sending.leftAt), destinationName: sending.destination.name,
                                               mode: sending.mode, window: window)
                }
                log.add(window == trip.sentWindow ? "still here" : "sent \(shown)")
                trip.sentWindow = window
                trip.acceptedAt = now
            } catch APIError.tripEnded {
                // The Worker says it's over (expired while this phone was offline, or ended elsewhere).
                guard activeTrip?.id == trip.id, !finishing else { return }
                return endedByItself(place: trip.destination.name, why: "the server says it's over")
            } catch APIError.unauthorised {
                stopLocally()
                session.signedOutElsewhere()
                return
            } catch {
                // Offline or refused: sentWindow is unchanged, so the next recompute tries again.
                log.add("couldn't send \(shown): tried again next time")
            }
        }
        guard let latest = activeTrip, latest.id == trip.id else { return } // cancelled or arrived meanwhile
        trip.extendedUntil = latest.extendedUntil // it may have been extended while this was on its way
        trip.savedFinish = latest.savedFinish
        trip.groupIds = latest.groupIds
        trip.watcherIds = latest.watcherIds
        store.save(trip)
        phase = .active(trip)
        present()
    }

    // MARK: Finish

    /// "I've arrived" (or automatic, near the destination).
    func arrive() async { await finish(.arrived) }

    /// "End trip".
    func cancel() async { await finish(.ended) }

    /// Signing out ends the trip here. The answer is what's left to tell the Worker, with the sign-out itself.
    func stopForSignOut() async -> SavedFinish? {
        await finishSettled()
        guard !endIfExpired() else { return nil }
        let left = savedFinish ?? workerId.map { SavedFinish(how: .ended, trip: $0) }
        stopLocally() // first, so that no new update sets off
        await updates.settle()
        return left
    }

    /// Tells the Worker, then ends the trip here. With no connection, the trip and the tap are kept (so the others aren't
    /// told something stale) and `sendSavedFinish` tries again.
    private func finish(_ how: TripFinish) async {
        guard !endIfExpired(), let trip = current, let api = session.tripAPI() else { return }
        guard !finishing else {
            // A retry is on its way: the latest tap is what's sent next.
            if savedFinish != nil { keep(SavedFinish(how: how, trip: trip.id)) }
            return
        }
        finishing = true
        defer { finishing = false }
        let tripId = workerId
        await updates.settle()
        guard current?.id == trip.id else { return } // the update's answer was that it's over
        do {
            try await send(how, trip: tripId, with: api)
            finished(how, trip: trip.id)
        } catch APIError.unauthorised {
            signedOut()
        } catch {
            guard current?.id == trip.id else { return } // it expired meanwhile
            if PushRetry.isWorthRetrying(error) {
                keep(SavedFinish(how: how, trip: trip.id))
                log.add("couldn't send \(how.rawValue): kept, to try again")
                // Fixes arriving are what keep the app running with the phone locked.
                errorMessage = SavedFinish.explanation(how, whileAsleep: feed.latest != nil)
            } else {
                keep(nil)
                errorMessage = (how == .arrived ? "Couldn't tell the others you've arrived. " : "Couldn't end the trip. ")
                    + error.localizedDescription
            }
        }
    }

    /// Tries again to send a tap that had no connection: every 15 seconds while the app runs, and when it's opened.
    /// Only ever for the trip it was tapped for, so the Worker is asked which trip is under way first.
    private func sendSavedFinish() async {
        guard !endIfExpired(), let saved = savedFinish, !finishing, let api = session.tripAPI() else { return }
        finishing = true
        defer { finishing = false }
        await updates.settle()
        do {
            let check = saved.check(try await api.trips())
            // Asking took a moment: the trip may have expired, or the traveller tapped the other button.
            guard saved == savedFinish, saved.applies(to: current?.id, end: current?.end, now: Date().timeIntervalSince1970) else { return }
            switch check {
            case .wait: return
            case .over:
                errorMessage = nil
                return endedByItself(place: current?.place ?? "", why: "\(saved.how.rawValue) not sent, it was already over")
            case .send: try await send(saved.how, trip: workerId, with: api)
            }
            finished(saved.how, trip: saved.trip)
        } catch APIError.unauthorised {
            signedOut()
        } catch {
            guard !PushRetry.isWorthRetrying(error), current?.id == saved.trip else { return }
            keep(nil)
            errorMessage = error.localizedDescription
        }
    }

    /// What the Worker knows the current trip by. nil: a trip saved by a version that didn't keep it.
    private var workerId: Double? {
        switch phase {
        case .active(let trip): trip.leftAt
        case .train(let trip): trip.leftAt
        case .idle, .starting: nil
        }
    }

    private func send(_ how: TripFinish, trip: Double?, with api: KettleAPI) async throws {
        if how == .arrived { try await api.arrived(leftAt: trip) } else { try await api.cancelTrip(leftAt: trip) }
    }

    private func finished(_ how: TripFinish, trip: Double) {
        guard let current, current.id == trip else { return } // it expired while this was on its way
        if savedFinish != nil { errorMessage = nil } // that it was waiting is old news
        stopLocally()
        log.add(how == .arrived ? "arrived" : "ended by the traveller")
        let at = TripMath.formatTime(Date().timeIntervalSince1970)
        lastFinish = how == .arrived ? "Arrived at \(current.place) \(at)" : "Trip to \(current.place) ended"
        Task { await session.refreshTrips() }
    }

    private func signedOut() {
        stopLocally()
        session.signedOutElsewhere()
    }

    /// Keeps a tap with the trip, in its file, so a relaunch carries on with it. nil: nothing is waiting.
    private func keep(_ saved: SavedFinish?) {
        switch phase {
        case .active(var trip):
            trip.savedFinish = saved
            store.save(trip)
            phase = .active(trip)
        case .train(var trip):
            trip.savedFinish = saved
            trainStore.save(trip)
            phase = .train(trip)
        case .idle, .starting: break
        }
    }

    /// Ends the trip on this phone only (finished, expired, signed out, left its only group). Location goes first.
    /// `final`: what the traveller's Live Activity says for its last few minutes; nil takes it away at once.
    func stopLocally(showing final: LiveTripState? = nil) {
        feed.stop()
        myActivity.end(showing: final.map { MyTripState(trip: $0) })
        stillHeading.clear()
        arrival = nil
        store.clear()
        trainStore.clear()
        watcher?.cancel()
        watcher = nil
        watchers = []
        sentTo = nil
        unsentExtension = nil
        shownAsking = nil
        locationHealth = nil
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
    case noPermission, noFix, noRoute(TravelMode, RouteAnswer)

    var errorDescription: String? {
        switch self {
        case .noPermission:
            "\(Config.appName) needs your location during a trip. Allow it in Settings → \(Config.appName) → Location."
        case .noFix:
            "Couldn't find where you are. Try again in a moment, ideally outdoors."
        case .noRoute(let mode, let answer): answer.problem(for: mode)
        }
    }
}
