import SwiftUI

extension TravelMode {
    var symbol: String {
        switch self {
        case .drive: "car.fill"
        case .walk: "figure.walk"
        case .transit: "bus.fill"
        case .train: "tram.fill"
        }
    }
}

extension Color {
    /// Running late (v2 look: amber).
    static let kettleAmber = Color(red: 0.96, green: 0.62, blue: 0.04)
}

/// Someone else's trip, as the Worker shows it: "Sam · Home", the window, the status.
struct SharedTripCard: View {
    let trip: SharedTrip

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Label("\(trip.traveller) · \(trip.destinationName)", systemImage: trip.mode.symbol)
                .font(.headline)
            if let window = trip.window, trip.status != .cancelled {
                Text(window)
                    .font(.system(.largeTitle, design: .rounded).weight(.semibold).monospacedDigit())
                    .strikethrough(trip.status == .arrived, color: .secondary)
            }
            HStack(spacing: 6) {
                Text(trip.statusText).foregroundStyle(statusColor)
                Text("·").foregroundStyle(.secondary)
                Text(trip.leftText).foregroundStyle(.secondary)
            }
            .font(.subheadline)
        }
        .padding(.vertical, 4)
        .accessibilityElement(children: .combine)
    }

    private var statusColor: Color {
        switch trip.status {
        case .enRoute: .kettleTeal
        case .late: .kettleAmber
        case .arrived: .green
        case .cancelled: .secondary
        }
    }
}

/// A small note on the trip when the navigation app didn't open.
struct NavigationProblemText: View {
    @Environment(TripController.self) private var trips

    var body: some View {
        if let problem = trips.navigationProblem {
            Text(problem).font(.footnote).foregroundStyle(.secondary)
        }
    }
}

/// Location has gone in the middle of the trip: what that means for the others, and what to do.
struct LocationNote: View {
    @Environment(TripController.self) private var trips

    var body: some View {
        if let note = trips.locationNote {
            Label(note, systemImage: "location.slash").font(.footnote).foregroundStyle(Color.kettleAmber)
        }
    }
}

/// This phone's trip: the window the others see, and I've arrived / End trip.
struct MyTripCard: View {
    let trip: ActiveTrip
    @Environment(TripController.self) private var trips

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Label("You · \(trip.destination.name)", systemImage: trip.mode.symbol)
                .font(.headline)
            if let window = trip.sentWindow {
                Text(TripMath.formatWindow(etaEarly: window.etaEarly, etaLate: window.etaLate) ?? "")
                    .font(.system(.largeTitle, design: .rounded).weight(.semibold).monospacedDigit())
                if trips.locationNote == nil {
                    Text("Others see this. It updates as you go.")
                        .font(.footnote).foregroundStyle(.secondary)
                }
            }
            LocationNote()
            WatchersView()
            if trips.preciseLocationOff {
                Text("Precise Location is off, so arrival isn't detected. Tap I've arrived when you get there.")
                    .font(.footnote).foregroundStyle(Color.kettleAmber)
            }
            Button { Task { await trips.navigate() } } label: {
                Label("Navigate", systemImage: "arrow.triangle.turn.up.right.diamond")
            }
            .buttonStyle(.bordered)
            NavigationProblemText()
            EndTripButtons()
        }
        .padding(.vertical, 4)
    }
}

/// Who has been sent this trip: "Sending to Sam…", "Sent to Sam", or why not. Never "seen": nothing says so.
struct WatchersView: View {
    @Environment(TripController.self) private var trips

    var body: some View {
        ForEach(trips.watchers) { watcher in
            Label(watcher.text, systemImage: symbol(watcher.status))
                .font(.footnote)
                .foregroundStyle(colour(watcher.status))
        }
    }

    private func symbol(_ status: Watcher.Status) -> String {
        switch status {
        case .sending: "paperplane"
        case .sent: "checkmark.circle"
        case .failed: "exclamationmark.triangle"
        }
    }

    private func colour(_ status: Watcher.Status) -> Color {
        if case .failed = status { .kettleAmber } else { .secondary }
    }
}

/// The two ways to end a trip, full width so they're easy to find and hit.
struct EndTripButtons: View {
    @Environment(TripController.self) private var trips
    @State private var confirmEnd = false

    var body: some View {
        VStack(spacing: 8) {
            if let saved = trips.savedFinish {
                Text(saved.waitingText)
                    .font(.footnote).foregroundStyle(Color.kettleAmber)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            Button { Task { await trips.arrive() } } label: {
                Label("I've arrived", systemImage: "checkmark").frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent)
            Button(role: .destructive) { confirmEnd = true } label: {
                Label("End trip", systemImage: "xmark").frame(maxWidth: .infinity)
            }
            .buttonStyle(.bordered)
        }
        .font(.headline)
        .controlSize(.large)
        .padding(.top, 4)
        .confirmationDialog("End this trip?", isPresented: $confirmEnd, titleVisibility: .visible) {
            Button("End trip", role: .destructive) { Task { await trips.cancel() } }
            Button("Keep going", role: .cancel) {}
        } message: {
            Text("The others will see it as cancelled.")
        }
    }
}
