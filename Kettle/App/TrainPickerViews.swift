import SwiftUI

/// The Train part of the start screen: boarding station → train → where to get off, then an optional final leg.
struct TrainSections: View {
    @Binding var from: Station?
    @Binding var train: TrainDeparture?
    @Binding var to: Station?
    @Binding var finalLegOn: Bool
    @Binding var finalLegPlace: SavedPlace?
    @Binding var finalLegMode: TravelMode
    /// Saved places that are on the map: only those can end a final leg.
    let places: [SavedPlace]
    @AppStorage(FinalLeg.minutesKey) private var minutes = FinalLeg.defaultMinutes

    var body: some View {
        Section("Which train?") {
            NavigationLink {
                StationPickerView { station in
                    if station != from { train = nil; to = nil }
                    from = station
                }
            } label: {
                LabeledContent("From", value: from?.name ?? "Choose a station")
            }
            if let from {
                NavigationLink {
                    DeparturesView(station: from) { picked in
                        if picked != train { to = nil }
                        train = picked
                    }
                } label: {
                    LabeledContent("Train", value: train.map { "\(TripMath.formatTime($0.scheduled)) to \($0.destination)" } ?? "Choose a train")
                }
                if let train {
                    NavigationLink {
                        CallingPointsView(station: from, train: train) { to = $0 }
                    } label: {
                        LabeledContent("Getting off at", value: to?.name ?? "Choose a station")
                    }
                }
            }
        }

        Section {
            Toggle("Then walk or drive home", isOn: $finalLegOn)
                .disabled(places.isEmpty)
            if finalLegOn {
                Picker("To", selection: $finalLegPlace) {
                    ForEach(places) { Text($0.name).tag(Optional($0)) }
                }
                Picker("How", selection: $finalLegMode) {
                    Text(TravelMode.walk.label).tag(TravelMode.walk)
                    Text(TravelMode.drive.label).tag(TravelMode.drive)
                }
                .pickerStyle(.segmented)
            }
        } footer: {
            if places.isEmpty {
                Text("Add a saved place to include the way home from the station.")
            } else if finalLegOn {
                Text("Adds \(minutes) minutes to the train's arrival (change it under Trains on the main screen). Your location is used on this phone to tell when you're there.")
            } else {
                Text("The trip follows the train only, and ends when it gets in. Your location isn't used.")
            }
        }
    }
}

/// Search by name or three-letter code. The last few stations used come first.
struct StationPickerView: View {
    let onPick: (Station) -> Void
    @Environment(Session.self) private var session
    @Environment(\.dismiss) private var dismiss
    @State private var stations: [Station] = []
    @State private var query = ""
    @State private var problem: String?
    @AppStorage("recentStations") private var recentCodes = ""

    private var shown: [Station] {
        guard query.isEmpty else { return StationSearch.find(query, in: stations) }
        return recentCodes.split(separator: ",").compactMap { code in stations.first { $0.crs == String(code) } }
    }

    var body: some View {
        List {
            if let problem {
                Text(problem).foregroundStyle(.secondary)
                Button("Try again") { Task { await load() } }
            } else if stations.isEmpty {
                ProgressView()
            } else if shown.isEmpty {
                Text(query.isEmpty ? "Search by station name or code." : "No station found.").foregroundStyle(.secondary)
            }
            ForEach(shown) { station in
                Button {
                    remember(station)
                    onPick(station)
                    dismiss()
                } label: {
                    LabeledContent(station.name, value: station.crs).foregroundStyle(.primary)
                }
            }
        }
        .navigationTitle("From")
        .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: "Station name or code")
        .autocorrectionDisabled()
        .task { await load() }
    }

    private func load() async {
        problem = nil
        let store = StationStore.onThisPhone
        let now = Date().timeIntervalSince1970
        let saved = store.load()
        if let saved { stations = saved.stations }
        if let saved, now - saved.at < StationStore.maxAge { return }
        do {
            guard let api = session.tripAPI() else { return }
            stations = try await api.stations()
            store.save(stations, now: now)
        } catch {
            if stations.isEmpty { problem = error.localizedDescription } // an old list still works
        }
    }

    private func remember(_ station: Station) {
        let others = recentCodes.split(separator: ",").map(String.init).filter { $0 != station.crs }
        recentCodes = ([station.crs] + others).prefix(5).joined(separator: ",")
    }
}

/// The next departures: time, destination, platform and whether it's running to time.
struct DeparturesView: View {
    let station: Station
    let onPick: (TrainDeparture) -> Void
    @Environment(Session.self) private var session
    @Environment(\.dismiss) private var dismiss
    @State private var departures: [TrainDeparture]?
    @State private var problem: String?

    var body: some View {
        List {
            if let problem {
                Text(problem).foregroundStyle(.secondary)
            } else if departures == nil {
                ProgressView()
            } else if departures?.isEmpty == true {
                Text("No trains in the next two hours.").foregroundStyle(.secondary)
            }
            ForEach(departures ?? []) { train in
                Button {
                    onPick(train)
                    dismiss()
                } label: {
                    HStack(alignment: .firstTextBaseline, spacing: 12) {
                        Text(TripMath.formatTime(train.scheduled)).font(.headline.monospacedDigit())
                        VStack(alignment: .leading, spacing: 2) {
                            Text(train.destination)
                            if let platform = train.platform {
                                Text("Platform \(platform)").font(.footnote).foregroundStyle(.secondary)
                            }
                        }
                        Spacer()
                        Text(train.statusText)
                            .font(.subheadline)
                            .foregroundStyle(train.cancelled ? Color.red : train.isLate ? Color.kettleAmber : Color.secondary)
                    }
                    .foregroundStyle(.primary)
                }
                .disabled(train.cancelled)
            }
        }
        .navigationTitle(station.name)
        .refreshable { await load() }
        .task { await load() }
    }

    private func load() async {
        guard let api = session.tripAPI() else { return }
        do {
            departures = try await api.departures(from: station.crs)
            problem = nil
        } catch is CancellationError {
        } catch {
            problem = error.localizedDescription
        }
    }
}

/// Where this train stops after the boarding station.
struct CallingPointsView: View {
    let station: Station
    let train: TrainDeparture
    let onPick: (Station) -> Void
    @Environment(Session.self) private var session
    @Environment(\.dismiss) private var dismiss
    @State private var calls: [CallingPoint]?
    @State private var problem: String?

    var body: some View {
        List {
            if let problem {
                Text(problem).foregroundStyle(.secondary)
            } else if calls == nil {
                ProgressView()
            } else if calls?.isEmpty == true {
                Text("This train has no more stops.").foregroundStyle(.secondary)
            }
            ForEach(calls ?? []) { call in
                Button {
                    onPick(Station(crs: call.crs, name: call.name))
                    dismiss()
                } label: {
                    LabeledContent(call.name, value: call.cancelled ? "Cancelled" : TripMath.formatTime(call.expected))
                        .foregroundStyle(.primary)
                }
                .disabled(call.cancelled)
            }
        }
        .navigationTitle("Getting off at")
        .task {
            guard let api = session.tripAPI() else { return }
            do {
                calls = try await api.calls(of: train, from: station.crs)
            } catch {
                problem = error.localizedDescription
            }
        }
    }
}

/// This phone's train trip, as the others see it.
struct MyTrainCard: View {
    let trip: TrainTrip
    @Environment(TripController.self) private var trips

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Label("You · \(trip.destinationName)", systemImage: TravelMode.train.symbol).font(.headline)
            if let window = TripMath.formatWindow(etaEarly: trip.etaEarly, etaLate: trip.etaLate) {
                Text(window).font(.system(.largeTitle, design: .rounded).weight(.semibold).monospacedDigit())
            }
            Text(trip.statusText).font(.subheadline).foregroundStyle(trip.isLate ? Color.kettleAmber : Color.kettleTeal)
            Text("Others see this. It follows the train by itself.").font(.footnote).foregroundStyle(.secondary)
            LocationNote()
            WatchersView()
            if let leg = trip.finalLeg {
                Button {
                    Task { await trips.navigate() }
                } label: {
                    Label(leg.place.name == "Home" ? "Navigate home" : "Navigate to \(leg.place.name)",
                          systemImage: "arrow.triangle.turn.up.right.diamond")
                }
                .buttonStyle(.bordered)
            }
            NavigationProblemText()
            EndTripButtons()
        }
        .padding(.vertical, 4)
    }
}

/// Trains on the main screen: the final leg's length.
struct TrainSettingsSection: View {
    @AppStorage(FinalLeg.minutesKey) private var minutes = FinalLeg.defaultMinutes

    var body: some View {
        Section {
            Stepper("Station to home: \(minutes) min", value: $minutes, in: FinalLeg.minutesRange)
        } header: {
            Text("Trains")
        } footer: {
            Text("Added to a train's arrival when you choose to walk or drive home from the station.")
        }
    }
}

/// Testing tools. Hidden: tap "Signed in with Apple as…" five times to show or hide them.
struct DebugSection: View {
    static let key = "debugTools"
    @Environment(Session.self) private var session
    @Environment(TripController.self) private var trips
    @Environment(Welcome.self) private var welcome
    @State private var testPushResult: String?

    var body: some View {
        Section {
            Button("Send me a test Live Activity") {
                Task { testPushResult = await session.sendTestLiveActivity() }
            }
            NavigationLink("Trip log") { TripLogView() }
            Button("Show onboarding again") { welcome.showAgain() }
            ForEach(ReplayScenario.allCases) { scenario in
                Button("Replay a train: \(scenario.label)") { Task { await trips.startReplay(scenario) } }
                    .disabled(trips.phase != .idle)
            }
        } header: {
            Text("Testing")
        } footer: {
            Text("Replays are made-up trains, run 6 times faster than real ones. The others see them as your trip. They need trainReplay on the server.")
        }
        .disabled(session.isBusy)
        .alert("Test Live Activity", isPresented: Binding(get: { testPushResult != nil }, set: { if !$0 { testPushResult = nil } })) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(testPushResult ?? "")
        }
    }
}

/// The latest recalculations and sends (TripLog), newest first.
struct TripLogView: View {
    private let log = TripLog.shared

    var body: some View {
        List {
            if log.lines.isEmpty { Text("Nothing yet. Lines appear during a trip.").foregroundStyle(.secondary) }
            ForEach(Array(log.lines.enumerated().reversed()), id: \.offset) { _, line in
                Text(line).font(.footnote.monospaced())
            }
        }
        .navigationTitle("Trip log")
        .toolbar { ShareLink(item: log.lines.joined(separator: "\n")) }
    }
}
