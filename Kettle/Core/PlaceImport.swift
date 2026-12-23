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
        var places: [SavedPlace]
        var imported: Int
        /// Names of imported places whose address wasn't found on the map. They're kept, without a location.
        var notFound: [String]
    }

    /// Finds each place's address on the map and merges the places into `existing`: a place imported before
    /// (same id) is replaced where it stands, new ones are added at the end.
    static func run(_ v1Places: [V1Place], into existing: [SavedPlace], geocode: Geocoder) async -> Outcome {
        var places = existing
        var notFound: [String] = []
        for v1 in v1Places {
            var place = SavedPlace(
                id: v1.id,
                name: v1.name,
                address: v1.address,
                mode: TravelMode(rawValue: v1.mode) ?? .drive,
                station: v1.station,
                lastLeg: v1.lastLeg.flatMap(TravelMode.init(rawValue:)),
                latitude: nil,
                longitude: nil
            )
            if let found = try? await geocode(v1.address) {
                place.latitude = found.latitude
                place.longitude = found.longitude
            } else {
                notFound.append(v1.name)
            }
            if let index = places.firstIndex(where: { $0.id == place.id }) {
                places[index] = place
            } else {
                places.append(place)
            }
        }
        return Outcome(places: places, imported: v1Places.count, notFound: notFound)
    }
}
