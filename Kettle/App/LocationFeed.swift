import CoreLocation

/// The phone's location, only while a trip is under way (v2 decision 5). Low power by default: about 100 m
/// accuracy and a fix only after moving 100 m. Finer (10 m / 25 m) near the destination, so the arrival isn't
/// missed. Locations go to the trip, never anywhere else, and are never logged.
@MainActor
final class LocationFeed: NSObject, CLLocationManagerDelegate {
    private let manager = CLLocationManager()
    private var permissionWaiter: CheckedContinuation<Void, Never>?
    private var fixWaiters: [CheckedContinuation<LocationFix?, Never>] = []
    private var fine = false

    /// Every new fix while running.
    var onFix: (@MainActor (LocationFix) -> Void)?
    private(set) var latest: LocationFix?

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
        fine = true
        useFineUpdates(false)
        switch mode {
        case .drive: manager.activityType = .automotiveNavigation
        case .walk: manager.activityType = .fitness
        case .transit, .train: manager.activityType = .otherNavigation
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

    func stop() {
        manager.stopUpdatingLocation()
        manager.allowsBackgroundLocationUpdates = false
        latest = nil
        resumeFixWaiters(nil)
    }

    func useFineUpdates(_ wanted: Bool) {
        guard wanted != fine else { return }
        fine = wanted
        manager.desiredAccuracy = wanted ? kCLLocationAccuracyNearestTenMeters : kCLLocationAccuracyHundredMeters
        manager.distanceFilter = wanted ? 25 : 100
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
            guard decided, let waiter = self.permissionWaiter else { return }
            self.permissionWaiter = nil
            waiter.resume()
        }
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didFailWithError error: any Error) {
        // Usually transient (no fix yet). The trip carries on with its last ETA.
    }
}
