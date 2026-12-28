import Foundation

// Which group a trip is shared with: one, though the Worker accepts several. It's told only the id, and only when a trip
// starts.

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

/// The group last chosen for each saved place. Kept in a file of its own on this phone, and sent nowhere.
struct SharingChoices: Codable, Equatable, Sendable {
    private(set) var byPlace: [SavedPlace.ID: String] = [:]

    init() {}

    private enum CodingKeys: CodingKey { case byPlace }

    /// The file holds a list for each place, from when a trip could be shared with several groups. A place with more than
    /// one is forgotten, so it goes back to the main group.
    init(from decoder: any Decoder) throws {
        let lists = try decoder.container(keyedBy: CodingKeys.self).decode([SavedPlace.ID: [String]].self, forKey: .byPlace)
        byPlace = lists.compactMapValues { $0.count == 1 ? $0[0] : nil }
    }

    func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(byPlace.mapValues { [$0] }, forKey: .byPlace)
    }

    mutating func remember(_ groupId: String, for place: SavedPlace.ID) { byPlace[place] = groupId }

    /// The group to start with: the one last chosen for this place, or the main group if none ever was (or there's no
    /// saved place). nil: the person has left that group since. Nothing takes its place, so they have to choose.
    func groupId(for place: SavedPlace.ID?, me: Me) -> String? {
        guard let place, let chosen = byPlace[place] else { return me.mainGroup?.id }
        return me.groups([chosen]).first?.id
    }
}

/// The choice being made on the New trip screen: one group.
struct SharingSelection: Equatable, Sendable {
    /// Tapped on this screen. It stands whichever place is picked afterwards: picking a place must never change it.
    private(set) var picked: String?

    func groupId(for place: SavedPlace.ID?, choices: SharingChoices, me: Me) -> String? {
        guard let picked else { return choices.groupId(for: place, me: me) }
        return me.groups([picked]).first?.id
    }

    /// Takes the place of any earlier choice.
    mutating func choose(_ id: String) { picked = id }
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
