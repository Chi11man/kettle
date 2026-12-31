import MapKit
import SwiftUI

/// Add or edit a place: name, emoji, address (checked on a small map) and the usual way there.
struct PlaceEditView: View {
    @State private var place: SavedPlace
    private let isNew: Bool
    private let offersCurrentLocation: Bool
    private let onSave: () -> Void
    @Environment(Places.self) private var places
    @Environment(\.dismiss) private var dismiss

    init(place: SavedPlace, isNew: Bool, offersCurrentLocation: Bool = true, onSave: @escaping () -> Void = {}) {
        _place = State(initialValue: place)
        self.isNew = isNew
        self.offersCurrentLocation = offersCurrentLocation
        self.onSave = onSave
    }

    private var name: String? { DisplayName.clean(place.name) }
    /// A place imported without a location can still be renamed; a new one needs its address.
    private var canSave: Bool { name != nil && (place.isOnMap || !isNew) }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Name, like \(place.isHome ? "Home" : "Mum's")", text: $place.name)
                } header: {
                    Text("Name")
                } footer: {
                    if name == nil, !place.name.isEmpty { Text("Up to \(DisplayName.maxLength) characters.") }
                }

                Section("Address") {
                    NavigationLink {
                        AddressSearchView(title: "Address", offersCurrentLocation: offersCurrentLocation, onPick: use)
                    } label: {
                        if place.address.isEmpty {
                            Label("Find the address", systemImage: "magnifyingglass")
                        } else {
                            Text(place.address)
                        }
                    }
                    PasteLinkRow(onPick: use)
                    if let coordinate = place.coordinate {
                        PlaceMap(name: place.name, coordinate: coordinate)
                            .listRowInsets(EdgeInsets())
                        Text("Is the pin in the right spot? If not, tap the address and search again.")
                            .font(.footnote).foregroundStyle(.secondary)
                    } else if !place.address.isEmpty {
                        Text("Not found on the map. Tap the address to search for it.")
                            .font(.footnote).foregroundStyle(.orange)
                    }
                }

                Section("Emoji") { EmojiPicker(emoji: $place.emoji) }

                Section("Usually go by") {
                    Picker("Usually go by", selection: $place.mode) {
                        ForEach(TravelMode.allCases, id: \.self) { Text($0.label).tag($0) }
                    }
                    .pickerStyle(.segmented)
                    .labelsHidden()
                }
            }
            .navigationTitle(isNew ? (place.isHome ? "Set up Home" : "New place") : "Edit place")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) { Button("Save", action: save).disabled(!canSave) }
            }
        }
    }

    private func use(_ result: PlaceResult) {
        place.address = result.address.isEmpty ? result.title : result.address
        place.latitude = result.coordinate.latitude
        place.longitude = result.coordinate.longitude
        if place.name.isEmpty, result.isNamed { place.name = DisplayName.shortened(result.name) ?? "" }
    }

    private func save() {
        guard let name else { return }
        place.name = name
        places.save(place)
        dismiss()
        onSave()
    }
}

/// A still map with one pin, to check an address by eye.
struct PlaceMap: View {
    let name: String
    let coordinate: Coordinate

    var body: some View {
        Map(initialPosition: .region(MKCoordinateRegion(center: coordinate.clCoordinate,
                                                        latitudinalMeters: 400, longitudinalMeters: 400)),
            interactionModes: []) {
            Marker(name, coordinate: coordinate.clCoordinate)
        }
        .frame(height: 170)
        .id(coordinate) // a new address moves the map
        .accessibilityLabel("Map of the address")
    }
}

private struct EmojiPicker: View {
    @Binding var emoji: String?
    @State private var typed = ""

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
                choice(nil) { Image(systemName: "circle.slash").foregroundStyle(.secondary) }
                    .accessibilityLabel("No emoji")
                // One typed below shows here too, so it's clear which is in use.
                if let emoji, !PlaceEmoji.suggestions.contains(emoji) { choice(emoji) { Text(emoji) } }
                ForEach(PlaceEmoji.suggestions, id: \.self) { one in choice(one) { Text(one) } }
            }
        }
        TextField("Or type any emoji", text: $typed)
            .onChange(of: typed) {
                guard !typed.isEmpty else { return }
                if let last = PlaceEmoji.last(in: typed) { emoji = last }
                typed = ""
            }
    }

    private func choice(_ value: String?, @ViewBuilder label: () -> some View) -> some View {
        Button { emoji = value } label: {
            label()
                .font(.title2)
                .frame(width: 40, height: 40)
                .background(emoji == value ? Color.kettleTeal.opacity(0.25) : .clear, in: RoundedRectangle(cornerRadius: 10))
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(emoji == value ? .isSelected : [])
    }
}
