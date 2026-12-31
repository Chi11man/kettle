import Foundation

/// A place found on the map, by search or as where the phone is.
struct PlaceResult: Hashable, Sendable {
    let name: String
    let address: String
    let coordinate: Coordinate
    /// For suggesting what the others are told. nil: nothing's known but the point.
    var parts: PlaceParts?

    /// Whether `name` is a name ("Waitrose") rather than the address's first line, or nothing.
    var isNamed: Bool { !name.isEmpty && !address.hasPrefix(name) }

    /// What to call it on this phone.
    var title: String { !name.isEmpty ? name : !address.isEmpty ? address : "Pinned place" }

    /// A new saved place there, for the person to name and check before it's saved.
    func toSave(mode: TravelMode) -> SavedPlace {
        SavedPlace(id: UUID().uuidString, name: isNamed ? DisplayName.shortened(name) ?? "" : "", address: address.isEmpty ? title : address,
                   mode: mode, latitude: coordinate.latitude, longitude: coordinate.longitude)
    }
}
