import Foundation

/// A place saved on this phone. Its coordinates stay on the phone: the Worker gets the name when a trip starts, and
/// nothing else about it. `latitude`/`longitude` are nil until the address is found on the map.
struct SavedPlace: Codable, Hashable, Sendable, Identifiable {
    let id: String
    var name: String
    var address: String
    /// The usual way of getting there, preselected when a trip starts.
    var mode: TravelMode
    /// CRS code of the station nearest this place, for trains.
    var station: String?
    /// Station → place, for trains.
    var lastLeg: TravelMode?
    var latitude: Double?
    var longitude: Double?
    /// One emoji, shown beside the name on this phone only. nil: a plain symbol.
    var emoji: String?
    /// Pinned to the top, and can't be deleted. At most one place (see `PlaceList`).
    var isHome = false

    var coordinate: Coordinate? {
        guard let latitude, let longitude else { return nil }
        return Coordinate(latitude: latitude, longitude: longitude)
    }
    var isOnMap: Bool { coordinate != nil }

    /// Where a trip here goes: its name (the only part ever sent) and, for this phone, the point on the map.
    var destination: Destination? {
        guard let coordinate, let name = DisplayName.shortened(name) else { return nil }
        return Destination(name: name, coordinate: coordinate)
    }
}

extension SavedPlace {
    /// Files written before Home and emoji existed don't have those fields.
    init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = try c.decode(String.self, forKey: .name)
        address = try c.decodeIfPresent(String.self, forKey: .address) ?? ""
        mode = try c.decodeIfPresent(TravelMode.self, forKey: .mode) ?? .drive
        station = try c.decodeIfPresent(String.self, forKey: .station)
        lastLeg = try? c.decodeIfPresent(TravelMode.self, forKey: .lastLeg)
        latitude = try c.decodeIfPresent(Double.self, forKey: .latitude)
        longitude = try c.decodeIfPresent(Double.self, forKey: .longitude)
        emoji = try c.decodeIfPresent(String.self, forKey: .emoji)
        isHome = try c.decodeIfPresent(Bool.self, forKey: .isHome) ?? false
    }
}

/// The saved places in order: Home first if there is one, then the rest as the person arranged them.
struct PlaceList: Equatable, Sendable {
    private(set) var places: [SavedPlace]

    /// A place taken out of the list, and where it was, so it can be put back.
    struct Removed: Equatable, Sendable {
        let place: SavedPlace
        /// Its position among the places other than Home.
        let index: Int
    }

    /// Also the migration from before Home was special: with no Home yet, a place called "Home" becomes it.
    init(_ places: [SavedPlace] = []) {
        var rest = places
        let index = rest.firstIndex(where: \.isHome) ?? rest.firstIndex { Self.isCalledHome($0.name) }
        var home = index.map { rest.remove(at: $0) }
        home?.isHome = true
        for i in rest.indices { rest[i].isHome = false }
        self.places = (home.map { [$0] } ?? []) + rest
    }

    var home: SavedPlace? { places.first.flatMap { $0.isHome ? $0 : nil } }
    var others: [SavedPlace] { places.filter { !$0.isHome } }

    /// Replaces the place with the same id where it stands, or adds it at the end.
    mutating func save(_ place: SavedPlace) {
        var all = places
        if let index = all.firstIndex(where: { $0.id == place.id }) { all[index] = place } else { all.append(place) }
        self = PlaceList(all)
    }

    /// nil, changing nothing, for Home or an unknown id.
    mutating func delete(id: SavedPlace.ID) -> Removed? {
        var rest = others
        guard let index = rest.firstIndex(where: { $0.id == id }) else { return nil }
        let place = rest.remove(at: index)
        setOthers(rest)
        return Removed(place: place, index: index)
    }

    /// Undoes a delete.
    mutating func restore(_ removed: Removed) {
        guard !places.contains(where: { $0.id == removed.place.id }) else { return }
        var rest = others
        rest.insert(removed.place, at: min(removed.index, rest.count))
        setOthers(rest)
    }

    /// Reorders the places other than Home, with a SwiftUI list's `onMove` offsets.
    mutating func moveOthers(from offsets: IndexSet, to target: Int) {
        let all = others
        let moving = offsets.filter { all.indices.contains($0) }.map { all[$0] }
        var rest = all.enumerated().filter { !offsets.contains($0.offset) }.map(\.element)
        rest.insert(contentsOf: moving, at: min(max(0, target - offsets.count { $0 < target }), rest.count))
        setOthers(rest)
    }

    private mutating func setOthers(_ others: [SavedPlace]) {
        places = (home.map { [$0] } ?? []) + others
    }

    private static func isCalledHome(_ name: String) -> Bool {
        name.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == "home"
    }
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

    /// A copy of the file from before this version first changed it, or that this version couldn't fully read.
    var backupURL: URL { fileURL.deletingPathExtension().appendingPathExtension("backup.json") }

    /// Throws if there is a file but it can't be opened, so nobody takes that for "no places" and saves over it.
    /// A place that can't be understood is left out, and the file as it was is kept at `backupURL`.
    func load() throws -> PlaceList {
        guard FileManager.default.fileExists(atPath: fileURL.path) else { return PlaceList() }
        let data = try Data(contentsOf: fileURL)
        let entries = try? JSONDecoder().decode([Entry].self, from: data)
        let places = (entries ?? []).compactMap(\.place)
        let list = PlaceList(places)
        if entries?.count != places.count || list.places != places { try backUp(data) }
        return list
    }

    func save(_ list: PlaceList) throws {
        try FileManager.default.createDirectory(at: fileURL.deletingLastPathComponent(),
                                                withIntermediateDirectories: true)
        try write(JSONEncoder().encode(list.places), to: fileURL)
    }

    /// The first backup is the one worth having: later ones don't replace it.
    private func backUp(_ data: Data) throws {
        guard !FileManager.default.fileExists(atPath: backupURL.path) else { return }
        try write(data, to: backupURL)
    }

    private func write(_ data: Data, to url: URL) throws {
        try data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }

    /// One item of the file, which may not be a place this version understands.
    private struct Entry: Decodable {
        let place: SavedPlace?
        init(from decoder: any Decoder) throws { place = try? SavedPlace(from: decoder) }
    }
}

/// The emoji beside a place's name.
enum PlaceEmoji {
    static let suggestions = ["🏠", "🏡", "🏢", "🏫", "🏥", "🏋️", "⚽️", "🛒", "☕️", "🍽️", "🌳", "🏖️", "🚉", "✈️", "⛪️", "❤️", "👵", "👶"]

    /// The last emoji in `text` (so typing a new one replaces the old), or nil if there's none.
    static func last(in text: String) -> String? {
        text.last(where: isEmoji).map(String.init)
    }

    private static func isEmoji(_ character: Character) -> Bool {
        guard let first = character.unicodeScalars.first?.properties else { return false }
        // Digits and © count as "emoji" to Unicode, unless something after them asks for the picture form.
        return first.isEmojiPresentation || (first.isEmoji && character.unicodeScalars.count > 1)
    }
}
