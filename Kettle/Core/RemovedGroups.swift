import Foundation

// Noticing that someone else has taken this person out of a group, or that someone has joined one. The Worker only says
// who's in which group now, so the phone keeps what it last showed, in a file of its own that's sent nowhere.

struct KnownGroups: Codable, Equatable, Sendable {
    struct Known: Codable, Equatable, Sendable {
        let id: String
        var name: String
        var isMain: Bool
        /// Everyone this person has been told about, or who was there first.
        var memberIds: Set<Member.ID>
        /// They've been taken out of it, and haven't read the notice yet.
        var gone = false

        init(_ group: PeopleGroup) {
            id = group.id
            name = group.name
            isMain = group.isMain
            memberIds = Set(group.members.map(\.id))
        }
    }

    let userId: String
    private(set) var groups: [Known]

    init(_ me: Me) {
        userId = me.user.id
        groups = me.groups.map(Known.init)
    }

    /// They left this one themselves, on this phone: nothing to tell them.
    mutating func left(_ id: String) { groups.removeAll { $0.id == id } }

    /// Takes in what the Worker says now, except what the person hasn't been told: a group that has gone stays, marked, and
    /// newcomers aren't added. In a group they've just come to, or come back to, everyone was there first.
    mutating func update(_ me: Me) {
        let present = me.groups.map { group in
            var known = Known(group)
            if let old = groups.first(where: { $0.id == group.id }), !old.gone { known.memberIds.formIntersection(old.memberIds) }
            return known
        }
        let gone = groups.filter { old in !present.contains { $0.id == old.id } }.map { old in
            var old = old
            old.gone = true
            return old
        }
        groups = present + gone
    }

    mutating func seen(_ notice: RemovalNotice) { groups.removeAll { $0.gone && notice.groupIds.contains($0.id) } }

    mutating func seen(_ notice: JoinNotice) {
        for index in groups.indices { groups[index].memberIds.formUnion(notice.joined[groups[index].id] ?? []) }
    }
}

/// "Kim joined Home": everyone who has joined since this person last dismissed it, in one message.
struct JoinNotice: Equatable, Sendable {
    let message: String
    /// Who it names, by group: dismissing it covers them, and nobody who joins later.
    let joined: [PeopleGroup.ID: Set<Member.ID>]

    /// `known` must be up to date (`update`). nil: nobody new.
    init?(known: KnownGroups, me: Me) {
        var joined: [PeopleGroup.ID: Set<Member.ID>] = [:]
        var parts: [String] = []
        for group in me.groups {
            guard let old = known.groups.first(where: { $0.id == group.id }) else { continue }
            let new = group.members.filter { $0.id != me.user.id && !old.memberIds.contains($0.id) }
            guard !new.isEmpty else { continue }
            joined[group.id] = Set(new.map(\.id))
            parts.append("\(new.map(\.displayName).formatted(.list(type: .and))) joined \(group.name)")
        }
        guard !parts.isEmpty else { return nil }
        self.joined = joined
        message = parts.joined(separator: "\n")
    }
}

/// What to say, and ask, when groups have gone.
struct RemovalNotice: Equatable, Sendable {
    let groupIds: [String]
    let title: String
    let message: String
    /// The groups to pick a new main one from, if the main one went. Empty: no need to ask.
    let mainChoices: [PeopleGroup]

    /// `known` must be up to date (`update`). nil: nothing has gone.
    init?(known: KnownGroups, me: Me) {
        let gone = known.groups.filter(\.gone)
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

    /// Compares what this phone last showed with what the Worker says now. What the person hasn't been told stays in the
    /// file, so closing the app doesn't lose it. No file, or someone else's: everything is as they found it.
    func check(_ me: Me, leaving: String? = nil) -> (removal: RemovalNotice?, joins: JoinNotice?) {
        var known = load() ?? KnownGroups(me)
        if known.userId != me.user.id { known = KnownGroups(me) }
        if let leaving { known.left(leaving) }
        known.update(me)
        save(known)
        return (RemovalNotice(known: known, me: me), JoinNotice(known: known, me: me))
    }

    func seen(_ notice: RemovalNotice) { change { $0.seen(notice) } }
    func seen(_ notice: JoinNotice) { change { $0.seen(notice) } }

    private func change(_ body: (inout KnownGroups) -> Void) {
        guard var known = load() else { return }
        body(&known)
        save(known)
    }
}

/// What removing someone means, before the group's creator does it.
enum RemovingMember {
    static func message(_ name: String, from group: String) -> String {
        "You'll stop seeing each other's trips in \(group), and a trip they've shared only with \(group) ends. "
            + "All unused invites to \(group) will stop working. Their other groups don't change."
    }
}
