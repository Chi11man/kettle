import Foundation
import Testing

@Suite("Which group a trip is shared with")
struct SharingTests {
    let alex = Member(id: "u_alex", displayName: "Alex"), sam = Member(id: "u_sam", displayName: "Sam"), kim = Member(id: "u_kim", displayName: "Kim")

    func me(_ groups: [(id: String, main: Bool, members: [Member])]) -> Me {
        Me(user: alex, groups: groups.map { PeopleGroup(id: $0.id, name: $0.id.capitalized, isMain: $0.main, members: $0.members) })
    }
    var three: Me { me([("home", true, [alex, sam, kim]), ("work", false, [alex, kim]), ("club", false, [alex])]) }

    @Test("With no earlier choice, or no saved place, it's the main group, whichever that is now")
    func mainByDefault() {
        #expect(SharingChoices().groupId(for: "gym", me: three) == "home")
        #expect(SharingChoices().groupId(for: nil, me: three) == "home")
        #expect(SharingChoices().groupId(for: "gym", me: me([("home", false, [alex]), ("work", true, [alex])])) == "work")
    }

    @Test("The last choice is remembered for each place by itself")
    func remembered() {
        var choices = SharingChoices()
        choices.remember("work", for: "gym")
        choices.remember("work", for: "library")
        choices.remember("club", for: "gym")
        #expect(choices.groupId(for: "gym", me: three) == "club")
        #expect(choices.groupId(for: "library", me: three) == "work")
        #expect(choices.groupId(for: "shop", me: three) == "home")
        #expect(choices.groupId(for: nil, me: three) == "home")
    }

    @Test("If the remembered group has gone, nothing takes its place, not even the main one, until they choose")
    func left() {
        var choices = SharingChoices()
        choices.remember("gone", for: "gym")
        var selection = SharingSelection()
        #expect(selection.groupId(for: "gym", choices: choices, me: three) == nil)
        selection.choose("work")
        #expect(selection.groupId(for: "gym", choices: choices, me: three) == "work")
    }

    @Test("Joining a group never changes a choice")
    func neverAdded() {
        var choices = SharingChoices()
        choices.remember("home", for: "gym")
        let before = me([("home", true, [alex])])
        for place in ["gym", "shop"] {
            #expect(choices.groupId(for: place, me: before) == choices.groupId(for: place, me: three))
        }
    }

    @Test("Tapping a group replaces the last one, tapping it again keeps it, and it stands whichever place is picked next")
    func oneAtATime() {
        var choices = SharingChoices()
        choices.remember("club", for: "gym")
        var selection = SharingSelection()
        #expect(selection.groupId(for: "gym", choices: choices, me: three) == "club")
        for id in ["home", "work", "work"] {
            selection.choose(id)
            #expect(selection.groupId(for: nil, choices: choices, me: three) == id)
            #expect(selection.groupId(for: "gym", choices: choices, me: three) == id)
        }
    }

    @Test("A place that remembers more than one group, from an earlier version, goes back to the main group")
    func severalForgotten() throws {
        let store = SharingChoiceStore(fileURL: FileManager.default.temporaryDirectory.appendingPathComponent("sharing-\(UUID()).json"))
        defer { try? FileManager.default.removeItem(at: store.fileURL) }
        // The second has one group left of the two, which still isn't what they chose.
        try Data(#"{"byPlace":{"gym":["work","club"],"library":["work","gone"],"shop":["work"]}}"#.utf8).write(to: store.fileURL)
        let choices = try #require(store.load())
        #expect(choices.groupId(for: "gym", me: three) == "home")
        #expect(choices.groupId(for: "library", me: three) == "home")
        #expect(choices.groupId(for: "shop", me: three) == "work")
        store.save(choices)
        #expect(store.load() == choices)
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
        choices.remember("work", for: "gym")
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
