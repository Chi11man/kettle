import MapKit
import SwiftUI
#if canImport(UIKit)
import UIKit
#endif

/// Opens the chosen navigation app. The destination goes straight to that app, on this phone.
@MainActor
enum Navigator {
    static var installed: Set<NavigationApp> {
        #if canImport(UIKit)
        var found: Set<NavigationApp> = []
        for app in NavigationApp.allCases {
            if let check = app.installCheck, UIApplication.shared.canOpenURL(check) { found.insert(app) }
        }
        return found
        #else
        return []
        #endif
    }

    static var chosen: NavigationApp {
        UserDefaults.standard.string(forKey: NavigationApp.key).flatMap(NavigationApp.init) ?? .standard
    }

    /// False if iOS wouldn't open it, e.g. because Two Sugars is no longer on screen.
    static func open(_ app: NavigationApp, to destination: Coordinate, mode: TravelMode) async -> Bool {
        #if canImport(UIKit)
        var olderMaps = true
        if #available(iOS 18.4, *) { olderMaps = false }
        if app == .apple, mode == .cycle, olderMaps {
            return await MKMapItem(placemark: MKPlacemark(coordinate: destination.clCoordinate))
                .openInMaps(launchOptions: [MKLaunchOptionsDirectionsModeKey: MKLaunchOptionsDirectionsModeCycling])
        }
        guard let url = app.directions(to: destination, mode: mode, olderMaps: olderMaps) else { return false }
        return await withCheckedContinuation { waiter in
            UIApplication.shared.open(url, options: [:]) { waiter.resume(returning: $0) }
        }
        #else
        return false
        #endif
    }
}

/// "Open in Google Maps?", once a trip has started. Swiping it away is the same as Not now.
struct NavigationOfferView: View {
    let app: NavigationApp
    @Environment(TripController.self) private var trips
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        ScrollView { // room for large text sizes
            VStack(spacing: 12) {
                Text("Open in \(app.label)?").font(.title2.bold())
                Text("Your trip has started, and carries on either way.")
                    .foregroundStyle(.secondary)
                    .padding(.bottom, 8)
                Button {
                    dismiss()
                    Task { await trips.navigate(with: app) }
                } label: {
                    Text("Open").frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent)
                .controlSize(.large)
                Button("Not now") { dismiss() }
                    .controlSize(.large)
            }
            .multilineTextAlignment(.center)
            .padding(24)
        }
        .tint(.kettleTeal)
        .presentationDetents([.height(260), .large])
    }
}

/// "Navigate with", on the main screen.
struct NavigationSettingsSection: View {
    @AppStorage(NavigationApp.key) private var chosen = NavigationApp.standard
    @State private var installed: Set<NavigationApp> = []
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        Section {
            Picker("Navigate with", selection: shown) {
                ForEach(NavigationApp.choices(installed: installed)) { Text($0.label).tag($0) }
            }
        } header: {
            Text("Navigation")
        } footer: {
            Text(shown.wrappedValue == .waze
                ? "Offered once your trip has started. Waze is for driving only, so walking, cycling and transit open in Apple Maps."
                : "Offered once your trip has started, except for trains. Your trip has a Navigate button too.")
        }
        .onAppear { installed = Navigator.installed }
        .onChange(of: scenePhase) { if scenePhase == .active { installed = Navigator.installed } }
    }

    /// Shows Apple Maps while the chosen app isn't installed, without forgetting the choice.
    private var shown: Binding<NavigationApp> {
        Binding(get: { chosen.available(installed: installed) }, set: { chosen = $0 })
    }
}
