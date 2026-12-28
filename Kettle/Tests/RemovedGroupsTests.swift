import Foundation
import Testing

@Suite("Being removed from a group, and others joining")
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
            #expect(store.check(me("home", "work")).removal == nil)
            let notice = store.check(me("home")).removal
            #expect(notice?.title == "You're no longer in Work")
            #expect(notice?.groupIds == ["work"])
            #expect(notice?.mainChoices.isEmpty == true)
        }
    }

    @Test("If it was the main group, they choose a new one, unless only one is left")
    func main() {
        withStore { store in
            _ = store.check(me("home", "work", "club")).removal
            #expect(store.check(me("work", "club")).removal?.mainChoices.map(\.id) == ["work", "club"])
            #expect(store.check(me("club")).removal?.mainChoices.isEmpty == true)
        }
    }

    @Test("If it was the only group, it offers to create or join one")
    func only() {
        withStore { store in
            _ = store.check(me("home")).removal
            #expect(store.check(me()).removal?.message == "You can create a group, or join one with an invite code.")
        }
    }

    @Test("It's still there after a relaunch, until the person has seen it")
    func kept() throws {
        try withStore { store in
            _ = store.check(me("home", "work")).removal
            #expect(store.check(me("home")).removal != nil)
            #expect(KnownGroupsStore(fileURL: store.fileURL).check(me("home")).removal != nil)
            store.seen(try #require(store.check(me("home")).removal))
            #expect(store.check(me("home")).removal == nil)
        }
    }

    @Test("Leaving, joining, renaming and signing in as someone else say nothing")
    func silent() {
        withStore { store in
            _ = store.check(me("home", "work")).removal
            #expect(store.check(me("home"), leaving: "work").removal == nil)
            #expect(store.check(me("home", "club")).removal == nil)
            #expect(store.check(me(user: Member(id: "u_sam", displayName: "Sam"))).removal == nil)
        }
    }

    @Test("Leaving one group doesn't hide being removed from another")
    func both() {
        withStore { store in
            _ = store.check(me("home", "work", "club")).removal
            #expect(store.check(me("home"), leaving: "work").removal?.title == "You're no longer in Club")
        }
    }

    // MARK: Joining

    let sam = Member(id: "u_sam", displayName: "Sam"), kim = Member(id: "u_kim", displayName: "Kim"), jo = Member(id: "u_jo", displayName: "Jo")

    func groups(_ list: (String, [Member])...) -> Me {
        Me(user: alex, groups: list.enumerated().map { PeopleGroup(id: $1.0, name: $1.0.capitalized, isMain: $0 == 0, members: $1.1) })
    }

    @Test("Says who joined, until it's dismissed, even after a relaunch")
    func joined() throws {
        try withStore { store in
            _ = store.check(groups(("home", [alex])))
            #expect(store.check(groups(("home", [alex, sam]))).joins?.message == "Sam joined Home")
            let notice = try #require(KnownGroupsStore(fileURL: store.fileURL).check(groups(("home", [alex, sam]))).joins)
            #expect(notice.message == "Sam joined Home")
            store.seen(notice)
            #expect(store.check(groups(("home", [alex, sam]))).joins == nil)
        }
    }

    @Test("Several people make one message, and dismissing it doesn't cover someone who joins later")
    func several() throws {
        try withStore { store in
            _ = store.check(groups(("home", [alex]), ("work", [alex])))
            let both = groups(("home", [alex, sam, kim]), ("work", [alex, jo]))
            let notice = try #require(store.check(both).joins)
            let names = ["Sam", "Kim"].formatted(.list(type: .and))
            #expect(notice.message == "\(names) joined Home\nJo joined Work")
            _ = store.check(groups(("home", [alex, sam, kim, jo]), ("work", [alex, jo])))
            store.seen(notice)
            #expect(store.check(groups(("home", [alex, sam, kim, jo]), ("work", [alex, jo]))).joins?.message == "Jo joined Home")
        }
    }

    @Test("Nobody who was there first: on the first run, after joining or creating a group, or as someone else")
    func thereFirst() {
        withStore { store in
            #expect(store.check(groups(("home", [alex, sam]))).joins == nil)
            #expect(store.check(groups(("home", [alex, sam]), ("work", [kim, alex]), ("club", [alex]))).joins == nil)
            let kims = Me(user: kim, groups: groups(("home", [alex, sam, kim])).groups)
            #expect(store.check(kims).joins == nil)
        }
    }

    @Test("Coming back to a group after being removed, or leaving, names nobody who joined meanwhile")
    func cameBack() {
        withStore { store in
            _ = store.check(groups(("home", [alex]), ("work", [alex, sam])))
            #expect(store.check(groups(("home", [alex]))).removal != nil)
            let back = store.check(groups(("home", [alex]), ("work", [sam, kim, alex])))
            #expect(back.removal == nil)
            #expect(back.joins == nil)
            _ = store.check(groups(("home", [alex])), leaving: "work")
            #expect(store.check(groups(("home", [alex]), ("work", [sam, kim, jo, alex]))).joins == nil)
        }
    }

    @Test("Someone who goes before it's dismissed isn't named, and is if they join again")
    func joinedAndLeft() {
        withStore { store in
            _ = store.check(groups(("home", [alex, sam])))
            #expect(store.check(groups(("home", [alex, sam, kim]))).joins != nil)
            #expect(store.check(groups(("home", [alex]))).joins == nil)
            #expect(store.check(groups(("home", [alex, sam]))).joins?.message == "Sam joined Home")
        }
    }

    @Test("Reading one notice leaves the other")
    func apart() throws {
        try withStore { store in
            _ = store.check(groups(("home", [alex]), ("work", [alex])))
            let now = groups(("home", [alex, sam]))
            store.seen(try #require(store.check(now).removal))
            let left = store.check(now)
            #expect(left.removal == nil)
            store.seen(try #require(left.joins))
            #expect(store.check(now).joins == nil)
        }
    }

    @Test("Signing out deletes what was kept, so signing in again names nobody")
    func signedOut() {
        withStore { store in
            _ = store.check(groups(("home", [alex])))
            store.clear()
            #expect(!FileManager.default.fileExists(atPath: store.fileURL.path))
            #expect(store.check(groups(("home", [alex, sam]))).joins == nil)
        }
    }

    @Test("The remove question says unused invites stop working")
    func question() {
        #expect(RemovingMember.message("Kim", from: "Home").contains("All unused invites to Home will stop working."))
    }
}
