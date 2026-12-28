import Foundation

// Noticing that someone else has taken this person out of a group. The Worker only says which groups they're in now, so
// the phone keeps the names of the ones it last showed, in a file of its own that's sent nowhere.

struct KnownGroups: Codable, Equatable, Sendable {
    struct Known: Codable, Equatable, Sendable {
        let id: String
        let name: String
        let isMain: Bool
    }

    let userId: String
    private(set) var groups: [Known]

    init(_ me: Me) {
        userId = me.user.id
        groups = me.groups.map { Known(id: $0.id, name: $0.name, isMain: $0.isMain) }
    }

    /// They left this one themselves, on this phone: nothing to tell them.
    mutating func left(_ id: String) { groups.removeAll { $0.id == id } }
}

/// What to say, and ask, when groups have gone.
struct RemovalNotice: Equatable, Sendable {
    let groupIds: [String]
    let title: String
    let message: String
    /// The groups to pick a new main one from, if the main one went. Empty: no need to ask.
    let mainChoices: [PeopleGroup]

    /// nil: nothing has gone, or these were someone else's groups.
    init?(known: KnownGroups, me: Me) {
        guard known.userId == me.user.id else { return nil }
        let gone = known.groups.filter { old in !me.groups.contains { $0.id == old.id } }
        guard !gone.isEmpty else { return nil }
        groupIds = gone.map(\.id)
        title = "You're no longer in \(gone.map(\.name).formatted(.list(type: .and)))"
        mainChoices = me.groups.count > 1 && gone.contains(where: \.isMain) ? me.groups : []
        if me.groups.isEmpty {
            message = "You can create a group, or join one with an invite code."
        } else if mainChoices.isEmpty {
            message = "Your other groups haven't changed."
        } else {
            message = "It was your main group. Choose which one is your main group now."
        }
    }
}

struct KnownGroupsStore: Sendable {
    let fileURL: URL

    static var onThisPhone: KnownGroupsStore {
        KnownGroupsStore(fileURL: PlaceStore.onThisPhone.fileURL.deletingLastPathComponent().appendingPathComponent("groups.json"))
    }

    func load() -> KnownGroups? {
        (try? Data(contentsOf: fileURL)).flatMap { try? JSONDecoder().decode(KnownGroups.self, from: $0) }
    }

    func save(_ known: KnownGroups) {
        try? FileManager.default.createDirectory(at: fileURL.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? JSONEncoder().encode(known).write(to: fileURL, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }

    func clear() { try? FileManager.default.removeItem(at: fileURL) }

    /// Compares what this phone last showed with what the Worker says now. Until the person has seen the notice the old
    /// list stays, so closing the app doesn't lose it.
    func check(_ me: Me, leaving: String? = nil) -> RemovalNotice? {
        var known = load() ?? KnownGroups(me)
        if let leaving { known.left(leaving) }
        let notice = RemovalNotice(known: known, me: me)
        save(notice == nil ? KnownGroups(me) : known)
        return notice
    }
}

/// What removing someone means, before the group's creator does it.
enum RemovingMember {
    /// `codesLeft`: there are unused codes made by others, which they may have been given.
    static func message(_ name: String, from group: String, codesLeft: Bool) -> String {
        "You'll stop seeing each other's trips in \(group), and a trip they've shared only with \(group) ends. "
            + "Invite codes \(name) made for it stop working. Their other groups don't change."
            + (codesLeft ? " If they've been given one of the other unused invites, cancel it too." : "")
    }
}
