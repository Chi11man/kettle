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

/// This phone's trip: the window the others see, and Cancel / I've arrived.
struct MyTripCard: View {
    let trip: ActiveTrip
    @Environment(TripController.self) private var trips
    @State private var confirmCancel = false

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Label("You · \(trip.destination.name)", systemImage: trip.mode.symbol)
                .font(.headline)
            if let window = trip.sentWindow {
                Text(TripMath.formatWindow(etaEarly: window.etaEarly, etaLate: window.etaLate) ?? "")
                    .font(.system(.largeTitle, design: .rounded).weight(.semibold).monospacedDigit())
                Text("Others see this. It updates as you go.")
                    .font(.footnote).foregroundStyle(.secondary)
            }
            if trips.preciseLocationOff {
                Text("Precise Location is off, so arrival isn't detected. Tap I've arrived when you get there.")
                    .font(.footnote).foregroundStyle(Color.kettleAmber)
            }
            Button { Task { await trips.navigate() } } label: {
                Label("Navigate", systemImage: "arrow.triangle.turn.up.right.diamond")
            }
            .buttonStyle(.bordered)
            NavigationProblemText()
            HStack {
                Button("I've arrived") { Task { await trips.arrive() } }
                    .buttonStyle(.borderedProminent)
                Spacer()
                Button("Cancel trip", role: .destructive) { confirmCancel = true }
                    .buttonStyle(.bordered)
            }
            .padding(.top, 4)
        }
        .padding(.vertical, 4)
        .confirmationDialog("Cancel this trip?", isPresented: $confirmCancel, titleVisibility: .visible) {
            Button("Cancel trip", role: .destructive) { Task { await trips.cancel() } }
            Button("Keep going", role: .cancel) {}
        } message: {
            Text("The others will see it as cancelled.")
        }
    }
}
