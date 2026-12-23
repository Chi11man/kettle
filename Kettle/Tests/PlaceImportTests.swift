import Foundation
import Testing

@Suite("Import saved places from the Kettle web app")
struct PlaceImportTests {
    let home = V1Place(id: "p1", name: "Home", address: "1 High St", mode: "drive", station: "RDG", lastLeg: "walk")
    let gym = V1Place(id: "p2", name: "Gym", address: "Nowhere at all", mode: "walk", station: nil, lastLeg: nil)

    /// Finds "1 High St" only.
    let geocode: Geocoder = { address in address == "1 High St" ? (latitude: 51.45, longitude: -0.97) : nil }

    @Test func placesAreFoundOnTheMapOnThePhone() async {
        let outcome = await PlaceImport.run([home, gym], into: [], geocode: geocode)
        #expect(outcome.imported == 2)
        #expect(outcome.notFound == ["Gym"])
        let saved = outcome.places
        #expect(saved.map(\.name) == ["Home", "Gym"])
        #expect(saved[0].isOnMap && saved[0].latitude == 51.45)
        #expect(saved[0].mode == .drive && saved[0].station == "RDG" && saved[0].lastLeg == .walk)
        #expect(!saved[1].isOnMap) // kept, without a location
        #expect(saved[1].mode == .walk)
    }

    @Test func importingAgainReplacesRatherThanDuplicates() async {
        let mine = SavedPlace(id: "local-1", name: "Mum's", address: "3 Lane", mode: .drive)
        let first = await PlaceImport.run([home], into: [mine], geocode: geocode)
        let renamed = V1Place(id: "p1", name: "Home sweet home", address: "1 High St", mode: "walk",
                              station: nil, lastLeg: nil)
        let second = await PlaceImport.run([renamed, gym], into: first.places, geocode: geocode)
        #expect(second.places.map(\.id) == ["local-1", "p1", "p2"])
        #expect(second.places[1].name == "Home sweet home")
        #expect(second.places[1].mode == .walk)
    }

    @Test func aGeocoderErrorCountsAsNotFound() async {
        let failing: Geocoder = { _ in throw URLError(.notConnectedToInternet) }
        let outcome = await PlaceImport.run([home], into: [], geocode: failing)
        #expect(outcome.notFound == ["Home"])
        #expect(outcome.places.count == 1)
    }

    @Test func unknownModesFallBackToDrive() async {
        let odd = V1Place(id: "p3", name: "Odd", address: "1 High St", mode: "hovercraft", station: nil, lastLeg: "jetpack")
        let place = await PlaceImport.run([odd], into: [], geocode: geocode).places[0]
        #expect(place.mode == .drive)
        #expect(place.lastLeg == nil)
    }

    @Test func theStoreKeepsPlacesInAFileOnThePhone() throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let store = PlaceStore(fileURL: folder.appendingPathComponent("places.json"))
        #expect(store.load().isEmpty)
        let places = [SavedPlace(id: "p1", name: "Home", address: "1 High St", mode: .drive, latitude: 51.45, longitude: -0.97)]
        try store.save(places)
        #expect(store.load() == places)
    }
}
