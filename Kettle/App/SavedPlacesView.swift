import SwiftUI

/// The link to saved places, on the main screens.
struct PlacesSection: View {
    var body: some View {
        Section {
            NavigationLink("Saved places") { SavedPlacesView() }
        } footer: {
            Text("Kept on this phone only.")
        }
    }
}

/// Saved places on this phone. For now they come from the Kettle web app; adding and editing come later.
struct SavedPlacesView: View {
    @State private var places: [SavedPlace] = []
    @State private var importing = false

    var body: some View {
        List {
            if places.isEmpty {
                ContentUnavailableView("No saved places yet", systemImage: "mappin.and.ellipse",
                                       description: Text("Import the places you saved in the Kettle web app."))
            }
            ForEach(places) { place in
                VStack(alignment: .leading, spacing: 2) {
                    Text(place.name)
                    Text(detail(place))
                        .font(.footnote)
                        .foregroundStyle(place.isOnMap ? Color.secondary : Color.orange)
                }
            }
            .onDelete(perform: delete)
            Section {
                Button("Import from the Kettle web app") { importing = true }
            }
        }
        .navigationTitle("Saved places")
        .onAppear(perform: reload)
        .sheet(isPresented: $importing, onDismiss: reload) { ImportPlacesView() }
    }

    private func detail(_ place: SavedPlace) -> String {
        var parts = [place.mode.label]
        if let station = place.station { parts.append("station \(station)") }
        if !place.isOnMap { parts.append("not found on the map") }
        return parts.joined(separator: " · ")
    }

    private func reload() {
        places = PlaceStore.onThisPhone.load()
    }

    private func delete(at offsets: IndexSet) {
        places.remove(atOffsets: offsets)
        try? PlaceStore.onThisPhone.save(places)
    }
}
