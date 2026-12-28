import Foundation
import Testing

@Suite("Being removed from a group")
struct RemovedGroupsTests {
    let alex = Member(id: "u_alex", displayName: "Alex")

    /// The first is the main one.
    func me(_ ids: String..., user: Member? = nil) -> Me {
        Me(user: user ?? alex, groups: ids.enumerated().map { PeopleGroup(id: $1, name: $1.capitalized, isMain: $0 == 0, members: [alex]) })
    }
    func withStore(_ body: (KnownGroupsStore) throws -> Void) rethrows {
        let store = KnownGroupsStore(fileURL: FileManager.default.temporaryDirectory.appendingPathComponent("groups-\(UUID()).json"))
        defer { store.clear() }
        try body(store)
    }

    @Test("Says which group has gone, once it's been seen here")
    func gone() {
        withStore { store in
            #expect(store.check(me("home", "work")) == nil)
            let notice = store.check(me("home"))
            #expect(notice?.title == "You're no longer in Work")
            #expect(notice?.groupIds == ["work"])
            #expect(notice?.mainChoices.isEmpty == true)
        }
    }

    @Test("If it was the main group, they choose a new one, unless only one is left")
    func main() {
        withStore { store in
            _ = store.check(me("home", "work", "club"))
            #expect(store.check(me("work", "club"))?.mainChoices.map(\.id) == ["work", "club"])
            #expect(store.check(me("club"))?.mainChoices.isEmpty == true)
        }
    }

    @Test("If it was the only group, it offers to create or join one")
    func only() {
        withStore { store in
            _ = store.check(me("home"))
            #expect(store.check(me())?.message == "You can create a group, or join one with an invite code.")
        }
    }

    @Test("It's still there after a relaunch, until the person has seen it")
    func kept() {
        withStore { store in
            _ = store.check(me("home", "work"))
            #expect(store.check(me("home")) != nil)
            #expect(KnownGroupsStore(fileURL: store.fileURL).check(me("home")) != nil)
            store.save(KnownGroups(me("home")))
            #expect(store.check(me("home")) == nil)
        }
    }

    @Test("Leaving, joining, renaming and signing in as someone else say nothing")
    func silent() {
        withStore { store in
            _ = store.check(me("home", "work"))
            #expect(store.check(me("home"), leaving: "work") == nil)
            #expect(store.check(me("home", "club")) == nil)
            #expect(store.check(me(user: Member(id: "u_sam", displayName: "Sam"))) == nil)
        }
    }

    @Test("Leaving one group doesn't hide being removed from another")
    func both() {
        withStore { store in
            _ = store.check(me("home", "work", "club"))
            #expect(store.check(me("home"), leaving: "work")?.title == "You're no longer in Club")
        }
    }
}
