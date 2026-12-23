import SwiftUI

/// Where to (a saved place, or "Somewhere else…") and how (Drive, Walk, Transit). Train comes later.
struct StartTripView: View {
    @Environment(TripController.self) private var trips
    @Environment(\.dismiss) private var dismiss
    @State private var places: [SavedPlace] = []
    @State private var destination: Destination?
    @State private var mode: TravelMode = .drive

    static let modes: [TravelMode] = [.drive, .walk, .transit]

    var body: some View {
        NavigationStack {
            Form {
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

                Section("How?") {
                    Picker("Mode", selection: $mode) {
                        ForEach(Self.modes, id: \.self) { mode in
                            Text(mode.label).tag(mode)
                        }
                    }
                    .pickerStyle(.segmented)
                    .labelsHidden()
                }

                Section {
                    Button {
                        guard let destination else { return }
                        let chosenMode = mode
                        dismiss()
                        Task { await trips.start(to: destination, mode: chosenMode) }
                    } label: {
                        Text("Go").frame(maxWidth: .infinity).font(.headline)
                    }
                    .disabled(destination == nil)
                } footer: {
                    Text("Your location is used on this phone only, while the trip is under way. The others see where you're going and when you'll arrive.")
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
            }
        }
    }

    private func choose(_ place: SavedPlace) {
        guard let latitude = place.latitude, let longitude = place.longitude,
              let name = DisplayName.shortened(place.name) else { return }
        destination = Destination(name: name, coordinate: Coordinate(latitude: latitude, longitude: longitude))
        mode = Self.modes.contains(place.mode) ? place.mode : .transit // a train place: Transit until trains come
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
