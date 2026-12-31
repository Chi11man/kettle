import CoreLocation

/// The phone's location, only while a trip is under way, or once when saving a place as "my
/// current location". Low power by default: about 100 m accuracy, which rarely needs GPS. Finer (10 m) within 1 km,
/// and the best accuracy just round the destination, so arrival can be confirmed. Locations go to the trip, never anywhere else, and are never logged.
@MainActor
final class LocationFeed: NSObject, CLLocationManagerDelegate {
    private let manager = CLLocationManager()
    private var permissionWaiter: CheckedContinuation<Void, Never>?
    private var fixWaiters: [CheckedContinuation<LocationFix?, Never>] = []
    private var precision: LocationPrecision?

    /// Every new fix while running.
    var onFix: (@MainActor (LocationFix) -> Void)?
    private(set) var latest: LocationFix?
    /// Location has been allowed or refused, perhaps in the middle of a trip.
    var onPermission: (@MainActor () -> Void)?

    override init() {
        super.init()
        manager.delegate = self
    }

    /// "While Using the App" or "Always".
    var isAllowed: Bool {
        switch manager.authorizationStatus {
        case .notDetermined, .denied, .restricted: false
        default: true
        }
    }

    /// Precise Location off means fixes are only good to a few kilometres: no automatic arrival.
    var isPrecise: Bool { manager.accuracyAuthorization == .fullAccuracy }

    /// Asks for "While Using the App" the first time. True if location can be used.
    func requestPermission() async -> Bool {
        if manager.authorizationStatus == .notDetermined {
            await withCheckedContinuation { waiter in
                permissionWaiter = waiter
                manager.requestWhenInUseAuthorization()
            }
        }
        return isAllowed
    }

    func start(mode: TravelMode) {
        latest = nil
        precision = nil
        use(.low)
        switch mode {
        case .drive: manager.activityType = .automotiveNavigation
        case .walk, .cycle: manager.activityType = .fitness
        case .transit, .train, .other: manager.activityType = .otherNavigation
        }
        manager.pausesLocationUpdatesAutomatically = false
        // Keeps the trip going with the phone locked (blue location pill), with "While Using" permission.
        // Needs UIBackgroundModes "location" (project.yml).
        manager.allowsBackgroundLocationUpdates = true
        #if os(iOS)
        manager.showsBackgroundLocationIndicator = true
        #endif
        manager.startUpdatingLocation()
    }

    /// Back on screen mid-trip: iOS doesn't let a relaunch in the background turn location on, so ask again.
    func resume() { manager.startUpdatingLocation() }

    /// One fix, then location is off again. For saving a place, never for trips.
    func singleFix(timeout: Double) async -> LocationFix? {
        manager.desiredAccuracy = kCLLocationAccuracyNearestTenMeters
        manager.requestLocation()
        return await currentFix(timeout: timeout)
    }

    func stop() {
        manager.stopUpdatingLocation()
        manager.allowsBackgroundLocationUpdates = false
        latest = nil
        resumeFixWaiters(nil)
    }

    /// No fix for a while: a finer accuracy makes iOS look again, even standing still, without stopping location (which it
    /// wouldn't let start again in the background). The next fix sets the accuracy the trip needs.
    func lookAgain() {
        guard precision != .doorstep else { return use(.approach) }
        use(.doorstep)
    }

    func use(_ wanted: LocationPrecision) {
        guard wanted != precision else { return }
        precision = wanted
        switch wanted {
        case .far:
            manager.desiredAccuracy = kCLLocationAccuracyKilometer
            manager.distanceFilter = 1000
        case .low:
            // No distance filter: with one, iOS (16.4 on) may suspend the app while the phone stands still, and then
            // nothing is recalculated. The accuracy, not the filter, decides how hard the radios work.
            manager.desiredAccuracy = kCLLocationAccuracyHundredMeters
            manager.distanceFilter = kCLDistanceFilterNone
        case .approach:
            manager.desiredAccuracy = kCLLocationAccuracyNearestTenMeters
            manager.distanceFilter = kCLDistanceFilterNone
        case .doorstep:
            // Fixes keep coming while standing still, so "2 in a row" or "30 s inside" can be seen.
            manager.desiredAccuracy = kCLLocationAccuracyBest
            manager.distanceFilter = kCLDistanceFilterNone
        }
    }

    /// A recent fix, or the next one within `timeout` seconds; nil if none comes.
    func currentFix(timeout: Double) async -> LocationFix? {
        if let latest, Date().timeIntervalSince1970 - latest.time < 60 { return latest }
        return await withCheckedContinuation { waiter in
            fixWaiters.append(waiter)
            Task {
                try? await Task.sleep(for: .seconds(timeout))
                self.resumeFixWaiters(nil)
            }
        }
    }

    private func resumeFixWaiters(_ fix: LocationFix?) {
        let waiters = fixWaiters
        fixWaiters = []
        for waiter in waiters { waiter.resume(returning: fix) }
    }

    private func received(_ fix: LocationFix) {
        latest = fix
        resumeFixWaiters(fix)
        onFix?(fix)
    }

    // MARK: CLLocationManagerDelegate (called on the main thread: the manager was made there)

    nonisolated func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard let last = locations.last else { return }
        let fix = LocationFix(coordinate: Coordinate(last.coordinate), accuracy: last.horizontalAccuracy,
                              time: last.timestamp.timeIntervalSince1970)
        MainActor.assumeIsolated { self.received(fix) }
    }

    nonisolated func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        let decided = manager.authorizationStatus != .notDetermined
        MainActor.assumeIsolated {
            if decided { self.onPermission?() }
            guard decided, let waiter = self.permissionWaiter else { return }
            self.permissionWaiter = nil
            waiter.resume()
        }
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didFailWithError error: any Error) {
        // Usually transient (no fix yet). `LocationHealth` notices if it isn't.
    }
}
