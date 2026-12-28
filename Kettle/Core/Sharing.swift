import Foundation

// Which groups a trip is shared with. The Worker is told only the groups' ids, and only when a trip starts.

extension Me {
    var mainGroup: PeopleGroup? { groups.first(where: \.isMain) }

    /// The groups with these ids that this person is in, in their usual order.
    func groups(_ ids: [String]) -> [PeopleGroup] { groups.filter { ids.contains($0.id) } }

    /// Everyone else in these groups, once each, however many of them they're in.
    func others(in ids: [String]) -> [Member] {
        var seen: Set<String> = [user.id]
        return groups(ids).flatMap(\.members).filter { seen.insert($0.id).inserted }
    }
}

/// The groups last chosen for each saved place. Kept in a file of its own on this phone, and sent nowhere.
struct SharingChoices: Codable, Equatable, Sendable {
    private(set) var byPlace: [SavedPlace.ID: [String]] = [:]

    mutating func remember(_ groupIds: [String], for place: SavedPlace.ID) { byPlace[place] = groupIds }

    /// The groups to start with: those last chosen for this place, or the main group if none ever were (or there's no
    /// saved place). A group the person has left since is dropped and nothing takes its place, so this can be empty:
    /// then they have to choose.
    func groupIds(for place: SavedPlace.ID?, me: Me) -> [String] {
        guard let place, let chosen = byPlace[place] else { return me.mainGroup.map { [$0.id] } ?? [] }
        return me.groups(chosen).map(\.id)
    }
}

/// The choice being made on the New trip screen.
struct SharingSelection: Equatable, Sendable {
    /// Ticked by hand on this screen. It stands whichever place is picked afterwards: picking a place must never add a group.
    private(set) var picked: [String]?

    func groupIds(for place: SavedPlace.ID?, choices: SharingChoices, me: Me) -> [String] {
        guard let picked else { return choices.groupIds(for: place, me: me) }
        return me.groups(picked).map(\.id)
    }

    mutating func toggle(_ id: String, from current: [String]) {
        picked = current.contains(id) ? current.filter { $0 != id } : current + [id]
    }
}

struct SharingChoiceStore: Sendable {
    let fileURL: URL

    static var onThisPhone: SharingChoiceStore {
        SharingChoiceStore(fileURL: PlaceStore.onThisPhone.fileURL.deletingLastPathComponent().appendingPathComponent("sharing.json"))
    }

    /// No file: nothing has been chosen yet. A file that can't be read or understood is nil, and never taken for that.
    func load() -> SharingChoices? {
        guard FileManager.default.fileExists(atPath: fileURL.path) else { return SharingChoices() }
        guard let data = try? Data(contentsOf: fileURL) else { return nil }
        return try? JSONDecoder().decode(SharingChoices.self, from: data)
    }

    func save(_ choices: SharingChoices) {
        try? FileManager.default.createDirectory(at: fileURL.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? JSONEncoder().encode(choices).write(to: fileURL, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }
}

/// What leaving a group means for the person, before they do it.
struct LeavingGroup: Equatable, Sendable {
    let group: PeopleGroup
    /// The groups they'd have to pick a new main one from. Empty: no need to ask.
    let mainChoices: [PeopleGroup]
    let message: String

    /// `tripGroupIds`: the groups the trip under way is shared with. nil: no trip.
    init(_ group: PeopleGroup, me: Me, tripGroupIds: [String]?) {
        self.group = group
        let others = me.groups.filter { $0.id != group.id }
        mainChoices = group.isMain && others.count > 1 ? others : []
        var parts = [group.members.count <= 1
            ? "You're the only one in \(group.name), so it will be deleted."
            : "You'll stop seeing trips shared with \(group.name), and they'll stop seeing yours. To come back, you'll need a new invite."]
        if let trip = tripGroupIds, trip.contains(group.id) {
            parts.append(trip.count == 1 ? "This also ends your trip." : "Your trip carries on for the others you're sharing it with.")
        }
        if !mainChoices.isEmpty { parts.append("Choose which group is your main one instead.") }
        message = parts.joined(separator: " ")
    }
}
