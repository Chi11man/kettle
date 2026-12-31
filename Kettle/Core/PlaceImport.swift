import Foundation

/// One saved place as the Kettle web app's Worker lists it (v1 `GET /places`). Never has coordinates.
struct V1Place: Decodable, Equatable, Sendable {
    let id: String
    let name: String
    let address: String
    let mode: String
    let station: String?
    let lastLeg: String?
}

/// Finds an address on the map, on this phone. nil when there's no match.
typealias Geocoder = @Sendable (String) async throws -> (latitude: Double, longitude: Double)?

/// The one-off "Import saved places from the Kettle web app" step (docs/households.md, migration step 3).
enum PlaceImport {
    struct Outcome: Equatable, Sendable {
        /// Every saved place after the import.
        var places: PlaceList
        var imported: Int
        /// Names of imported places whose address wasn't found on the map. They're kept, without a location.
        var notFound: [String]
    }

    /// Finds each place's address on the map and merges the places into `existing`: a place imported before
    /// (same id) is updated where it stands, keeping what the web app doesn't have (its emoji, and being Home),
    /// and new ones are added at the end.
    static func run(_ v1Places: [V1Place], into existing: PlaceList, geocode: Geocoder) async -> Outcome {
        var places = existing
        var notFound: [String] = []
        for v1 in v1Places {
            var place = SavedPlace(
                id: v1.id,
                name: v1.name,
                address: v1.address,
                mode: TravelMode(rawValue: v1.mode),
                station: v1.station,
                lastLeg: v1.lastLeg.map(TravelMode.init(rawValue:)).flatMap { $0.isKnown ? $0 : nil },
                latitude: nil,
                longitude: nil
            )
            let before = places.places.first { $0.id == v1.id }
            place.emoji = before?.emoji
            place.isHome = before?.isHome ?? false
            if let found = try? await geocode(v1.address) {
                place.latitude = found.latitude
                place.longitude = found.longitude
            } else if let before, before.isOnMap, before.address == v1.address {
                place.latitude = before.latitude // offline, say: the same address is still where it was
                place.longitude = before.longitude
            } else {
                notFound.append(v1.name)
            }
            places.save(place)
        }
        return Outcome(places: places, imported: v1Places.count, notFound: notFound)
    }
}
