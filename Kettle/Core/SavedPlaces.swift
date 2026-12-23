import Foundation

/// A place saved on this phone. Its coordinates stay on the phone: the app sends the Worker only times
/// (v2 decision 5). `latitude`/`longitude` are nil until the address is found on the map.
struct SavedPlace: Codable, Hashable, Sendable, Identifiable {
    let id: String
    var name: String
    var address: String
    var mode: TravelMode
    /// CRS code of the station nearest this place, for trains.
    var station: String?
    /// Station → place, for trains.
    var lastLeg: TravelMode?
    var latitude: Double?
    var longitude: Double?

    var isOnMap: Bool { latitude != nil && longitude != nil }
}

/// The saved places, in one JSON file on this phone (in the App Group, so the app's extensions can read it later).
struct PlaceStore: Sendable {
    let fileURL: URL

    static var onThisPhone: PlaceStore {
        let files = FileManager.default
        let folder = files.containerURL(forSecurityApplicationGroupIdentifier: Config.appGroup)
            ?? files.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        return PlaceStore(fileURL: folder.appendingPathComponent("places.json"))
    }

    func load() -> [SavedPlace] {
        guard let data = try? Data(contentsOf: fileURL) else { return [] }
        return (try? JSONDecoder().decode([SavedPlace].self, from: data)) ?? []
    }

    func save(_ places: [SavedPlace]) throws {
        try FileManager.default.createDirectory(at: fileURL.deletingLastPathComponent(),
                                                withIntermediateDirectories: true)
        var options: Data.WritingOptions = [.atomic]
        #if os(iOS)
        options.insert(.completeFileProtectionUntilFirstUserAuthentication)
        #endif
        try JSONEncoder().encode(places).write(to: fileURL, options: options)
    }
}
