import Foundation
import Testing

@Suite("Which groups a trip is shared with")
struct SharingTests {
    let alex = Member(id: "u_alex", displayName: "Alex"), sam = Member(id: "u_sam", displayName: "Sam"), kim = Member(id: "u_kim", displayName: "Kim")

    func me(_ groups: [(id: String, main: Bool, members: [Member])]) -> Me {
        Me(user: alex, groups: groups.map { PeopleGroup(id: $0.id, name: $0.id.capitalized, isMain: $0.main, members: $0.members) })
    }
    var three: Me { me([("home", true, [alex, sam, kim]), ("work", false, [alex, kim]), ("club", false, [alex])]) }

    @Test("With no earlier choice, or no saved place, it's the main group only, whichever that is now")
    func mainByDefault() {
        #expect(SharingChoices().groupIds(for: "gym", me: three) == ["home"])
        #expect(SharingChoices().groupIds(for: nil, me: three) == ["home"])
        #expect(SharingChoices().groupIds(for: "gym", me: me([("home", false, [alex]), ("work", true, [alex])])) == ["work"])
    }

    @Test("The last choice is remembered for each place by itself")
    func remembered() {
        var choices = SharingChoices()
        choices.remember(["work"], for: "gym")
        choices.remember(["home", "club"], for: "library")
        choices.remember(["club"], for: "gym")
        #expect(choices.groupIds(for: "gym", me: three) == ["club"])
        #expect(choices.groupIds(for: "library", me: three) == ["home", "club"])
        #expect(choices.groupIds(for: "shop", me: three) == ["home"])
        #expect(choices.groupIds(for: nil, me: three) == ["home"])
    }

    @Test("A group since left is dropped and nothing takes its place, not even the main one")
    func left() {
        var choices = SharingChoices()
        choices.remember(["work", "gone"], for: "gym")
        choices.remember(["gone"], for: "library")
        #expect(choices.groupIds(for: "gym", me: three) == ["work"])
        #expect(choices.groupIds(for: "library", me: three) == [])
    }

    @Test("Joining a group never adds it to a choice")
    func neverAdded() {
        var choices = SharingChoices()
        choices.remember(["home"], for: "gym")
        let before = me([("home", true, [alex])])
        #expect(choices.groupIds(for: "gym", me: before) == choices.groupIds(for: "gym", me: three))
        #expect(SharingChoices().groupIds(for: "shop", me: before) == SharingChoices().groupIds(for: "shop", me: three))
    }

    @Test("Ticked by hand, it stands whichever place is picked next")
    func byHand() {
        var choices = SharingChoices()
        choices.remember(["home", "work", "club"], for: "gym")
        var selection = SharingSelection()
        #expect(selection.groupIds(for: "gym", choices: choices, me: three) == ["home", "work", "club"])
        selection.toggle("work", from: ["home"]) // before a place is picked
        #expect(selection.groupIds(for: nil, choices: choices, me: three) == ["home", "work"])
        #expect(selection.groupIds(for: "gym", choices: choices, me: three) == ["home", "work"])
        selection.toggle("home", from: ["home", "work"])
        selection.toggle("work", from: ["work"])
        #expect(selection.groupIds(for: "gym", choices: choices, me: three) == []) // Go is off, not back to a default
    }

    @Test("Someone in two of the groups is listed once, and never the traveller")
    func others() {
        #expect(three.others(in: ["home", "work", "club"]) == [sam, kim])
        #expect(three.others(in: ["work"]) == [kim])
        #expect(three.others(in: ["club"]) == [])
    }

    @Test("Kept in its own file; one that can't be understood is never taken for no choices")
    func stored() throws {
        let store = SharingChoiceStore(fileURL: FileManager.default.temporaryDirectory.appendingPathComponent("sharing-\(UUID()).json"))
        defer { try? FileManager.default.removeItem(at: store.fileURL) }
        #expect(store.load() == SharingChoices())
        var choices = SharingChoices()
        choices.remember(["work"], for: "gym")
        store.save(choices)
        #expect(store.load() == choices)
        try Data("nonsense".utf8).write(to: store.fileURL)
        #expect(store.load() == nil)
        #expect(SharingChoiceStore.onThisPhone.fileURL != PlaceStore.onThisPhone.fileURL)
    }

    @Test("Leaving asks for a new main group only when there's a choice, and says what happens to a trip")
    func leaving() {
        let home = three.groups[0], work = three.groups[1], club = three.groups[2]
        #expect(LeavingGroup(home, me: three, tripGroupIds: nil).mainChoices.map(\.id) == ["work", "club"])
        #expect(LeavingGroup(work, me: three, tripGroupIds: nil).mainChoices.isEmpty)
        #expect(LeavingGroup(home, me: me([("home", true, [alex, sam]), ("work", false, [alex])]), tripGroupIds: nil).mainChoices.isEmpty)
        #expect(LeavingGroup(work, me: three, tripGroupIds: ["work"]).message.contains("ends your trip"))
        #expect(LeavingGroup(work, me: three, tripGroupIds: ["home", "work"]).message.contains("carries on"))
        #expect(!LeavingGroup(work, me: three, tripGroupIds: ["home"]).message.contains("trip carries on"))
        #expect(LeavingGroup(club, me: three, tripGroupIds: nil).message.contains("will be deleted"))
    }

    @Test("A trip's groups come from the Worker, and survive a relaunch")
    func tripGroups() throws {
        let json = #"{"travellerId":"u_alex","traveller":"Alex","destinationName":"Library","mode":"train","leftAt":1000,"etaEarly":2800,"etaLate":2920,"window":null,"leftText":"","status":"enRoute","statusText":"","updatedAt":1000,"mine":true,"groupIds":["home","work"]}"#
        let shared = try JSONDecoder().decode(SharedTrip.self, from: Data(json.utf8))
        let trip = TrainTrip(shared, finalLeg: nil)
        #expect(trip.groupIds == ["home", "work"])
        #expect(try JSONDecoder().decode(TrainTrip.self, from: JSONEncoder().encode(trip)) == trip)
    }
}
