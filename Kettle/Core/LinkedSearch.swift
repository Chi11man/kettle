import Foundation

/// What one search on Apple Maps came back with. Finding nothing isn't failing.
enum SearchAnswer: Equatable, Sendable {
    case found([PlaceResult])
    case failed
}

/// Looks for the place in a pasted link: the whole text, then less of it, until something is that place. Only ever offers
/// what it finds: the person chooses.
enum LinkedSearch {
    struct Outcome: Equatable, Sendable {
        /// The likeliest first.
        var places: [PlaceResult] = []
        /// A search went wrong, so there may be more to find.
        var failed = false
        /// Said above the results when none is clearly the place.
        var note: String?
    }

    enum Match: Int, Comparable, Sendable {
        /// Somewhere else, or there's no telling.
        case other
        /// Its address, but not under the link's name.
        case address
        case place
        static func < (a: Match, b: Match) -> Bool { a.rawValue < b.rawValue }
    }

    /// What to search for, in order, leaving out what can't be made or has been tried.
    static func searches(for link: LinkedText) -> [String] {
        let withPostcode = link.name.flatMap { name in link.postcode.map { "\(name), \($0)" } }
        // With no address, the town is only the end of the name.
        let withTown = link.address == nil ? nil : link.name.flatMap { name in link.town.map { "\(name), \($0)" } }
        var tried: Set<[String]> = [[]]
        return [link.text, withPostcode, withTown, link.address].compactMap { $0 }.filter { tried.insert(PlaceWords.list($0)).inserted }
    }

    /// nil: cancelled, so whatever it found is out of date.
    @MainActor
    static func run(_ link: LinkedText, search: (String) async -> SearchAnswer) async -> Outcome? {
        var all: [PlaceResult] = []
        var failed = false
        for text in searches(for: link) {
            guard !Task.isCancelled else { return nil }
            let answer = await search(text)
            guard !Task.isCancelled else { return nil }
            guard case .found(let places) = answer else { // likely offline: the next would fail as well
                failed = true
                break
            }
            all += places.filter { !all.contains($0) && isRelated($0, link) }
            if places.contains(where: { match($0, link) >= enough(for: link) }) { break }
        }
        let places = ranked(all, for: link)
        return Outcome(places: places, failed: failed, note: places.first.flatMap { note(for: match($0, link), link) })
    }

    /// The same place first, then its address, then by how near the postcode and town are; otherwise in Apple's order.
    static func ranked(_ places: [PlaceResult], for link: LinkedText) -> [PlaceResult] {
        let scored = places.enumerated().map { (offset: $0.offset, place: $0.element, score: score($0.element, link)) }
        return scored.sorted { a, b in
            a.score == b.score ? a.offset < b.offset : b.score.lexicographicallyPrecedes(a.score)
        }.map(\.place)
    }

    static func match(_ place: PlaceResult, _ link: LinkedText) -> Match {
        let near = nearness(place, link)
        let onStreet = isOnStreet(place, link)
        // Without anything to say where it is, there's nothing to doubt it by.
        if link.address == nil, link.town == nil { return .place }
        if let name = link.name {
            // Shops' postcodes differ a little between Google and Apple, but not their streets.
            let same = near == 2 || (near == 1 && (onStreet || link.postcode == nil || place.parts?.postcode == nil))
            if same, likeness(place, name) > 0 { return .place }
            // Another business there isn't the place, nor its address.
            guard place.parts?.business == nil else { return .other }
        }
        return near > 0 && (onStreet || link.street == nil) ? .address : .other
    }

    /// Apple can offer something across the world rather than nothing: neither the name nor the area.
    private static func isRelated(_ place: PlaceResult, _ link: LinkedText) -> Bool {
        match(place, link) != .other || nearness(place, link) > 0 || link.name.map { likeness(place, $0) > 0 } == true
    }

    /// With a name to look for, only its address isn't enough to stop at.
    private static func enough(for link: LinkedText) -> Match { link.name == nil ? .address : .place }

    private static func note(for match: Match, _ link: LinkedText) -> String? {
        switch match {
        case .place: return nil
        case .address: return link.name.map { "Couldn't find “\($0)” there, only its address." }
        case .other: return "None of these is an exact match, so check the address."
        }
    }

    private static func score(_ place: PlaceResult, _ link: LinkedText) -> [Int] {
        [match(place, link).rawValue, nearness(place, link), link.name.map { likeness(place, $0) } ?? 0]
    }

    /// 2: the same postcode. 1: the same town, or the link names neither. 0: elsewhere.
    private static func nearness(_ place: PlaceResult, _ link: LinkedText) -> Int {
        if let wanted = link.postcode, let has = place.parts?.postcode, plain(wanted) == plain(has) { return 2 }
        guard let town = link.town.map(PlaceWords.list) else { return link.postcode == nil ? 1 : 0 }
        // "London Road, Swindon" isn't in London, so its first line doesn't count.
        let address = place.address.split(separator: ",").map { PlaceWords.list(String($0)) }
        let parts = (address.count > 1 ? Array(address.dropFirst()) : address) + [place.parts?.area.map(PlaceWords.list) ?? []]
        return parts.contains { !town.isEmpty && ($0 == town || $0.starts(with: town)) } ? 1 : 0
    }

    private static func isOnStreet(_ place: PlaceResult, _ link: LinkedText) -> Bool {
        guard let street = link.street.map(PlaceWords.list) else { return false }
        return Set(street).isSubset(of: PlaceWords.list(place.address))
    }

    /// 3: the same name. 2: Apple's says more. 1: Apple's says less. 0: another name. Only a business can be other than exact:
    /// "Fox Lane" isn't The Fox.
    private static func likeness(_ place: PlaceResult, _ name: String) -> Int {
        let wanted = PlaceWords.name(name), has = PlaceWords.name(place.name)
        guard !wanted.isEmpty, !has.isEmpty else { return 0 }
        if wanted == has { return 3 }
        guard place.parts?.business != nil else { return 0 }
        return wanted.isSubset(of: has) ? 2 : has.isSubset(of: wanted) ? 1 : 0
    }

    private static func plain(_ postcode: String) -> String { postcode.uppercased().filter { $0 != " " } }
}

/// What the search says when there's nothing to show.
enum SearchMessage {
    static let failed = "The search failed. Check your connection and try again."

    static func nothingFound(for text: String) -> String {
        let words = LinkedText(text)
        return words.postcode == nil && words.town == nil
            ? "Nothing found. Try adding the town or postcode."
            : "Nothing found. Check the spelling, or try just the name or just the address."
    }
}
