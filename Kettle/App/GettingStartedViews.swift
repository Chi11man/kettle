import SwiftUI

/// One question while getting started: why, a button, and "Not now", which always leads on.
private struct StepScreen: View {
    let symbol: String
    let title: String
    let text: String
    let action: String
    var working = false
    var problem: String?
    let go: () -> Void
    let skip: () -> Void

    var body: some View {
        VStack(spacing: 16) {
            ScrollView {
                VStack(spacing: 16) {
                    Image(systemName: symbol)
                        .font(.system(size: 64))
                        .foregroundStyle(Color.kettleTeal)
                        .padding(.top, 72)
                        .accessibilityHidden(true)
                    Text(title).font(.title.bold())
                    Text(text).foregroundStyle(.secondary)
                }
                .multilineTextAlignment(.center)
                .frame(maxWidth: .infinity)
            }
            if let problem { Text(problem).font(.footnote).foregroundStyle(.orange) }
            Button(action: go) { Text(action).frame(maxWidth: .infinity) }
                .buttonStyle(.borderedProminent)
                .controlSize(.large)
                .disabled(working)
            Button("Not now", action: skip)
        }
        .tint(.kettleTeal)
        .padding(24)
    }
}

/// Explains notifications before iOS asks: iOS asks only once.
struct NotificationsStepView: View {
    @Environment(Session.self) private var session
    @Environment(Welcome.self) private var welcome
    @State private var asking = false

    var body: some View {
        StepScreen(symbol: "bell.badge", title: "See trips on your Lock Screen",
                   text: "When someone sets off, their arrival time appears on your Lock Screen and keeps itself up to date. Allow notifications so your phone can tell you.",
                   action: "Continue", working: asking) {
            asking = true
            Task {
                await session.liveActivities.requestNotifications()
                welcome.finished(.notifications) // asked: whatever the answer, move on
                asking = false
            }
        } skip: {
            welcome.finished(.notifications)
        }
    }
}

/// The first saved place. By address only: "my current location" would ask for location before the first trip.
struct HomeStepView: View {
    @Environment(Welcome.self) private var welcome
    @Environment(Places.self) private var places
    @State private var home: SavedPlace?
    @State private var isNew = true

    var body: some View {
        StepScreen(symbol: "house", title: "Where's home?",
                   text: "Save it once, and heading home takes a couple of taps. The address stays on this phone.",
                   action: "Set up Home", problem: places.problem) {
            isNew = places.list.home == nil // there may be one already when testing
            home = places.list.home ?? SavedPlace(id: UUID().uuidString, name: "Home", address: "", mode: .drive, isHome: true)
        } skip: {
            welcome.finished(.home)
        }
        .sheet(item: $home) { home in
            PlaceEditView(place: home, isNew: isNew, offersCurrentLocation: false) {
                // Not saved (the problem shows here): stay.
                if places.problem == nil { welcome.finished(.home) }
            }
        }
    }
}

/// On the main screen when notifications are off, so that skipping or refusing them can be put right.
struct NotificationsOffRow: View {
    @Environment(Session.self) private var session
    @Environment(\.openURL) private var openURL

    var body: some View {
        switch session.liveActivities.status.notifications {
        case .notAsked:
            row { Task { await session.liveActivities.requestNotifications() } }
        case .refused:
            row { if let settings = AppSettings.url { openURL(settings) } } // iOS won't ask twice
        case .unknown, .allowed:
            EmptyView()
        }
    }

    private func row(_ turnOn: @escaping () -> Void) -> some View {
        Button(action: turnOn) {
            Label("Turn on notifications to hear when someone sets off", systemImage: "bell.slash")
                .font(.footnote)
        }
    }
}
