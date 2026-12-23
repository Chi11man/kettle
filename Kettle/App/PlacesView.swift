import SwiftUI

/// The link to saved places, on the main screens.
struct PlacesSection: View {
    var body: some View {
        Section {
            NavigationLink("Saved places") { PlacesView() }
        } footer: {
            Text("Kept on this phone only.")
        }
    }
}

/// This person's places: Home pinned at the top, then the rest in the order they like.
struct PlacesView: View {
    @Environment(Places.self) private var places
    @State private var editing: Draft?
    @State private var importing = false
    @State private var removed: PlaceList.Removed?

    /// The place being added or edited.
    private struct Draft: Identifiable {
        let place: SavedPlace
        let isNew: Bool
        var id: String { place.id }
    }

    var body: some View {
        List {
            if let problem = places.problem {
                Text(problem).foregroundStyle(.red)
            }
            Section {
                if let home = places.list.home {
                    row(home)
                } else {
                    Button { add(name: "Home", isHome: true) } label: { Label("Set up Home", systemImage: "house") }
                }
            }
            Section {
                ForEach(places.list.others) { row($0) }
                    .onDelete(perform: delete)
                    .onMove { places.moveOthers(from: $0, to: $1) }
                Button { add(name: "", isHome: false) } label: { Label("Add a place", systemImage: "plus") }
            } footer: {
                Text("Your places stay on this phone. The others see only a place's name, when you set off for it.")
            }
            Section {
                Button("Import from the Kettle web app") { importing = true }
            }
        }
        .navigationTitle("Saved places")
        .toolbar { EditButton() }
        .onAppear { places.load() }
        .sheet(item: $editing) { PlaceEditView(place: $0.place, isNew: $0.isNew) }
        .sheet(isPresented: $importing) { ImportPlacesView() }
        .safeAreaInset(edge: .bottom) {
            if let removed {
                UndoBar(text: "Deleted \(removed.place.name)") {
                    places.restore(removed)
                    self.removed = nil
                }
            }
        }
        .animation(.default, value: removed)
        .task(id: removed) {
            guard removed != nil else { return }
            try? await Task.sleep(for: .seconds(6))
            if !Task.isCancelled { removed = nil }
        }
    }

    private func row(_ place: SavedPlace) -> some View {
        Button { editing = Draft(place: place, isNew: false) } label: {
            HStack(spacing: 12) {
                PlaceIcon(place: place)
                VStack(alignment: .leading, spacing: 2) {
                    Text(place.name).foregroundStyle(Color.primary)
                    Text(place.isOnMap ? place.address : "Not found on the map. Tap to set its address.")
                        .font(.footnote)
                        .foregroundStyle(place.isOnMap ? Color.secondary : Color.orange)
                        .lineLimit(2)
                }
            }
        }
    }

    private func add(name: String, isHome: Bool) {
        let place = SavedPlace(id: UUID().uuidString, name: name, address: "", mode: .drive, isHome: isHome)
        editing = Draft(place: place, isNew: true)
    }

    private func delete(at offsets: IndexSet) {
        let others = places.list.others
        for id in offsets.filter({ others.indices.contains($0) }).map({ others[$0].id }) {
            removed = places.delete(id: id)
        }
    }
}

/// A place's emoji, or a plain symbol.
struct PlaceIcon: View {
    let place: SavedPlace

    var body: some View {
        Group {
            if let emoji = place.emoji {
                Text(emoji)
            } else {
                Image(systemName: place.isHome ? "house.fill" : "mappin").foregroundStyle(Color.kettleTeal)
            }
        }
        .frame(width: 28)
        .accessibilityHidden(true)
    }
}

private struct UndoBar: View {
    let text: String
    let undo: () -> Void

    var body: some View {
        HStack {
            Text(text).lineLimit(1)
            Spacer()
            Button("Undo", action: undo).fontWeight(.semibold)
        }
        .padding()
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 14))
        .padding(.horizontal)
        .padding(.bottom, 8)
    }
}
