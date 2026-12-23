import SwiftUI

/// How (Drive, Walk, Transit, Train), then where to: a saved place or "Somewhere else…", or for a train, which one.
struct StartTripView: View {
    @Environment(TripController.self) private var trips
    @Environment(\.dismiss) private var dismiss
    @State private var places: [SavedPlace] = []
    @State private var destination: Destination?
    @State private var mode: TravelMode = .drive

    // Train
    @State private var from: Station?
    @State private var train: TrainDeparture?
    @State private var to: Station?
    @State private var finalLegOn = false
    @State private var finalLegPlace: SavedPlace?
    @State private var finalLegMode: TravelMode = .walk
    @AppStorage(FinalLeg.minutesKey) private var finalLegMinutes = FinalLeg.defaultMinutes

    private var placesOnMap: [SavedPlace] { places.filter(\.isOnMap) }

    var body: some View {
        NavigationStack {
            Form {
                Section("How?") {
                    Picker("Mode", selection: $mode) {
                        ForEach(TravelMode.allCases, id: \.self) { mode in
                            Text(mode.label).tag(mode)
                        }
                    }
                    .pickerStyle(.segmented)
                    .labelsHidden()
                }

                if mode == .train {
                    TrainSections(from: $from, train: $train, to: $to, finalLegOn: $finalLegOn,
                                  finalLegPlace: $finalLegPlace, finalLegMode: $finalLegMode, places: placesOnMap)
                } else {
                Section("Where to?") {
                    ForEach(places.filter(\.isOnMap)) { place in
                        Button {
                            choose(place)
                        } label: {
                            HStack {
                                Label(place.name, systemImage: place.mode.symbol).foregroundStyle(.primary)
                                Spacer()
                                if destination?.name == place.name { Image(systemName: "checkmark") }
                            }
                        }
                    }
                    NavigationLink {
                        PlaceSearchView { result in
                            destination = result
                        }
                    } label: {
                        if let destination, !places.contains(where: { $0.name == destination.name && $0.isOnMap }) {
                            HStack {
                                Label(destination.name, systemImage: "mappin")
                                Spacer()
                                Image(systemName: "checkmark")
                            }
                        } else {
                            Label("Somewhere else…", systemImage: "magnifyingglass")
                        }
                    }
                }
                }

                Section {
                    Button {
                        if mode == .train {
                            guard let choice = trainChoice else { return }
                            dismiss()
                            Task { await trips.start(train: choice) }
                            return
                        }
                        guard let destination else { return }
                        let chosenMode = mode
                        dismiss()
                        Task { await trips.start(to: destination, mode: chosenMode) }
                    } label: {
                        Text("Go").frame(maxWidth: .infinity).font(.headline)
                    }
                    .disabled(mode == .train ? trainChoice == nil : destination == nil)
                } footer: {
                    Text(mode == .train
                        ? "The others see where you're going, when you'll arrive and how the train is running."
                        : "Your location is used on this phone only, while the trip is under way. The others see where you're going and when you'll arrive.")
                }
            }
            .navigationTitle("New trip")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
            }
            .onAppear {
                places = PlaceStore.onThisPhone.load()
                if finalLegPlace == nil {
                    finalLegPlace = placesOnMap.first { $0.name.lowercased() == "home" } ?? placesOnMap.first
                }
            }
        }
    }

    private func choose(_ place: SavedPlace) {
        guard let latitude = place.latitude, let longitude = place.longitude,
              let name = DisplayName.shortened(place.name) else { return }
        destination = Destination(name: name, coordinate: Coordinate(latitude: latitude, longitude: longitude))
        mode = place.mode
        if place.mode == .train { // its usual way is by train: pick one, then on to the place
            finalLegPlace = place
            finalLegMode = place.lastLeg == .drive ? .drive : .walk
            finalLegOn = true
        }
    }

    /// Complete once a train and a stop are picked (and, with a final leg, a place).
    private var trainChoice: TrainChoice? {
        guard let from, let train, let to else { return nil }
        var leg: FinalLeg?
        if finalLegOn {
            guard let place = finalLegPlace, let latitude = place.latitude, let longitude = place.longitude,
                  let name = DisplayName.shortened(place.name) else { return nil }
            let end = Destination(name: name, coordinate: Coordinate(latitude: latitude, longitude: longitude))
            leg = FinalLeg(place: end, mode: finalLegMode, minutes: finalLegMinutes)
        }
        return TrainChoice(serviceId: train.serviceId, runDate: train.runDate, from: from, to: to, finalLeg: leg)
    }
}

/// "Somewhere else…": search Apple Maps for a place or address.
struct PlaceSearchView: View {
    let onPick: (Destination) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var query = ""
    @State private var results: [PlaceResult] = []
    @State private var searching = false
    @State private var searched = false

    var body: some View {
        List {
            Section {
                TextField("Place or address", text: $query)
                    .autocorrectionDisabled()
                    .submitLabel(.search)
                    .onSubmit { Task { await search() } }
            } footer: {
                Text("Search runs on Apple Maps, as in the Maps app.")
            }
            if searching {
                ProgressView()
            } else if searched && results.isEmpty {
                Text("Nothing found. Try adding the town or postcode.").foregroundStyle(.secondary)
            }
            ForEach(results) { result in
                Button {
                    guard let name = DisplayName.shortened(result.name) else { return }
                    onPick(Destination(name: name, coordinate: result.coordinate))
                    dismiss()
                } label: {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(result.name).foregroundStyle(.primary)
                        if !result.address.isEmpty {
                            Text(result.address).font(.footnote).foregroundStyle(.secondary)
                        }
                    }
                }
            }
        }
        .navigationTitle("Somewhere else")
    }

    private func search() async {
        let text = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        searching = true
        // No location is asked for just to search: results are ranked near the last saved place, if any.
        let near = PlaceStore.onThisPhone.load().first(where: \.isOnMap)
            .map { Coordinate(latitude: $0.latitude!, longitude: $0.longitude!) }
        results = await PlaceSearch.find(text, near: near)
        searching = false
        searched = true
    }
}
