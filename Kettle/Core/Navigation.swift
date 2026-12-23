import Foundation

/// "Navigate with": the app offered once a trip has started, and opened with the destination. It's handed over on the phone only.
enum NavigationApp: String, CaseIterable, Sendable, Identifiable {
    case google, apple, waze, none

    /// The settings key (AppStorage), kept on this phone.
    static let key = "navigateWith"
    static let standard = NavigationApp.google

    var id: String { rawValue }

    var label: String {
        switch self {
        case .google: "Google Maps"
        case .apple: "Apple Maps"
        case .waze: "Waze"
        case .none: "Don't open navigation"
        }
    }

    /// What to ask iOS to find out whether it's installed. Each scheme is listed in project.yml too, or iOS always
    /// says no. nil: nothing to ask.
    var installCheck: URL? {
        switch self {
        case .google: URL(string: "comgooglemaps://")
        case .waze: URL(string: "waze://")
        case .apple, .none: nil
        }
    }

    /// The choices to show: only what's installed.
    static func choices(installed: Set<NavigationApp>) -> [NavigationApp] {
        allCases.filter { $0.installCheck == nil || installed.contains($0) }
    }

    /// This choice, or Apple Maps if the app isn't on this phone.
    func available(installed: Set<NavigationApp>) -> NavigationApp {
        Self.choices(installed: installed).contains(self) ? self : .apple
    }

    /// The app to offer once a trip has started ("Open in Google Maps?"). nil: don't ask. Waze only does driving,
    /// so other journeys go to Apple Maps. A train needs no navigation.
    func offer(for mode: TravelMode, installed: Set<NavigationApp>) -> NavigationApp? {
        guard self != .none, mode != .train else { return nil }
        let app = available(installed: installed)
        return app == .waze && mode != .drive ? .apple : app
    }

    /// The app for the trip's Navigate button. Tapping it asks for navigation, so it works with "Don't open
    /// navigation" too. For a train, `mode` is the last leg's.
    func forButton(mode: TravelMode, installed: Set<NavigationApp>) -> NavigationApp? {
        (self == .none ? .standard : self).offer(for: mode, installed: installed)
    }

    /// Directions from where the phone is to `destination`. nil where `offer(for:installed:)` wouldn't choose this app.
    /// `olderMaps`: before iOS 18.4, which introduced Apple's current links.
    func directions(to destination: Coordinate, mode: TravelMode, olderMaps: Bool = false) -> URL? {
        // Fixed decimals: never "1e-05", or a comma as the decimal point.
        let point = String(format: "%.6f,%.6f", destination.latitude, destination.longitude)
        let modeName: String
        switch mode {
        case .drive: modeName = "driving"
        case .walk: modeName = "walking"
        case .transit: modeName = "transit"
        case .train: return nil
        }
        switch self {
        case .google: // an empty saddr means "from here"
            return URL(string: "comgooglemaps://?saddr=&daddr=\(point)&directionsmode=\(modeName)")
        case .apple:
            if olderMaps {
                let flag = mode == .drive ? "d" : mode == .walk ? "w" : "r"
                return URL(string: "https://maps.apple.com/?daddr=\(point)&dirflg=\(flag)")
            }
            return URL(string: "https://maps.apple.com/directions?destination=\(point)&mode=\(modeName)")
        case .waze:
            return mode == .drive ? URL(string: "waze://?ll=\(point)&navigate=yes") : nil
        case .none:
            return nil
        }
    }
}
