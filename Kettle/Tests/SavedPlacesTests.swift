import Foundation
import Testing

private func place(_ id: String, _ name: String, isHome: Bool = false) -> SavedPlace {
    SavedPlace(id: id, name: name, address: "1 High St", mode: .drive, latitude: 51.45, longitude: -0.97, isHome: isHome)
}

@Suite("Saved places: Home first, order, delete and undo")
struct PlaceListTests {
    let list = PlaceList([place("h", "Home", isHome: true), place("a", "Gym"), place("b", "Mum's"), place("c", "Office")])
    private func ids(_ list: PlaceList) -> [String] { list.places.map(\.id) }

    @Test("Home is pinned to the top, wherever it was, and there's only ever one")
    func homeFirst() {
        let mixed = PlaceList([place("a", "Gym"), place("h", "Our flat", isHome: true), place("x", "Other", isHome: true)])
        #expect(ids(mixed) == ["h", "a", "x"])
        #expect(mixed.home?.name == "Our flat")
        #expect(mixed.others.allSatisfy { !$0.isHome })
    }

    @Test("Before Home was special: the place called Home becomes it; with none, nothing is made up")
    func migratesHome() {
        let old = PlaceList([place("a", "Gym"), place("b", " home ")])
        #expect(ids(old) == ["b", "a"] && old.home?.id == "b")
        #expect(PlaceList([place("a", "Gym"), place("b", "Home Bargains")]).home == nil)
        // With a real Home, another place called Home stays ordinary.
        #expect(PlaceList([place("b", "Home"), place("h", "Our flat", isHome: true)]).home?.id == "h")
        #expect(PlaceList().home == nil)
    }

    @Test func savingReplacesInPlaceOrAddsAtTheEnd() {
        var list = list
        var gym = list.others[0]
        gym.name = "Pool"
        gym.emoji = "🏊"
        list.save(gym)
        list.save(place("d", "Station"))
        #expect(ids(list) == ["h", "a", "b", "c", "d"])
        #expect(list.others[0] == gym)
        // Renaming Home doesn't stop it being Home.
        var home = list.home!
        home.name = "Our flat"
        list.save(home)
        #expect(list.home?.name == "Our flat")
    }

    @Test("Delete and undo puts the place back where it was; Home can't be deleted")
    func deleteAndUndo() throws {
        var list = list
        let deleted = list.delete(id: "b")
        let removed = try #require(deleted)
        #expect(ids(list) == ["h", "a", "c"])
        list.restore(removed)
        list.restore(removed) // twice does nothing more
        #expect(list == self.list)
        let refused = [list.delete(id: "h"), list.delete(id: "nope")]
        #expect(refused == [nil, nil])
        #expect(list == self.list)
        // Undo after the rest of the list has shrunk.
        let office = list.delete(id: "c")
        let last = try #require(office)
        _ = list.delete(id: "a")
        _ = list.delete(id: "b")
        list.restore(last)
        #expect(ids(list) == ["h", "c"])
    }

    @Test("Reordering moves the others and never Home")
    func reorder() {
        var moved = list
        moved.moveOthers(from: [2], to: 0)
        #expect(ids(moved) == ["h", "c", "a", "b"])
        moved.moveOthers(from: [0], to: 3) // SwiftUI's "after the last"
        #expect(ids(moved) == ["h", "a", "b", "c"])
        moved.moveOthers(from: [0, 1], to: 3)
        #expect(ids(moved) == ["h", "c", "a", "b"])
        moved.moveOthers(from: [1], to: 1)
        #expect(ids(moved) == ["h", "c", "a", "b"])
    }

    @Test("A trip gets the name, cut to what the Worker accepts, and the point for this phone's use")
    func destination() {
        let long = place("l", String(repeating: "x", count: 40))
        #expect(long.destination?.name.count == 30)
        #expect(long.destination?.coordinate == Coordinate(latitude: 51.45, longitude: -0.97))
        #expect(SavedPlace(id: "n", name: "Nowhere", address: "?", mode: .walk).destination == nil)
    }

    @Test func emoji() {
        #expect(PlaceEmoji.last(in: "🏠🏢") == "🏢")
        #expect(PlaceEmoji.last(in: "gym 🏋️ ") == "🏋️")
        #expect(PlaceEmoji.last(in: "👨‍👩‍👧") == "👨‍👩‍👧")
        #expect(PlaceEmoji.last(in: "a1#") == nil)
        #expect(PlaceEmoji.last(in: "") == nil)
        #expect(PlaceEmoji.suggestions.allSatisfy { PlaceEmoji.last(in: $0) == $0 })
    }
}

@Suite("Saved places: the file on this phone, and files from earlier versions")
struct PlaceStoreTests {
    /// Runs with a store in a fresh folder, holding `json` if given.
    private func withStore(_ json: String? = nil, _ body: (PlaceStore) throws -> Void) throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let store = PlaceStore(fileURL: folder.appendingPathComponent("places.json"))
        if let json { try Data(json.utf8).write(to: store.fileURL) }
        try body(store)
    }

    @Test func savesAndLoads() throws {
        try withStore { store in
            #expect(try store.load() == PlaceList())
            var home = place("h", "Home", isHome: true)
            home.emoji = "🏠"
            let list = PlaceList([home, place("a", "Gym")])
            try store.save(list)
            #expect(try store.load() == list)
            #expect(!FileManager.default.fileExists(atPath: store.backupURL.path))
        }
    }

    /// As the app wrote it up to M5: no emoji, no Home, in import order.
    private let old = """
    [{"id":"p1","name":"Office","address":"2 Station Rd","mode":"train","station":"RDG","lastLeg":"walk","latitude":51.4,"longitude":-0.9},
     {"id":"p2","name":"Home","address":"1 High St","mode":"drive","latitude":51.45,"longitude":-0.97},
     {"id":"p3","name":"Gym","address":"Nowhere at all","mode":"walk"}]
    """

    @Test("An earlier version's places all survive the update, Home becomes Home, and the old file is kept")
    func migration() throws {
        try withStore(old) { store in
            let list = try store.load()
            #expect(list.places.map(\.id) == ["p2", "p1", "p3"])
            #expect(list.home?.address == "1 High St")
            let office = list.others[0]
            #expect(office.mode == .train && office.station == "RDG" && office.lastLeg == .walk && office.latitude == 51.4)
            #expect(!list.others[1].isOnMap && list.others[1].emoji == nil)
            try store.save(list)
            #expect(try store.load() == list) // the same again next time
            #expect(try String(contentsOf: store.backupURL, encoding: .utf8) == old)
        }
    }

    @Test("One place that can't be read doesn't take the others with it, and isn't lost from the backup")
    func oneBadPlace() throws {
        let json = #"[{"id":"p1","name":"Gym","address":"x","mode":"hover"},{"name":"no id"},{"id":"p2","name":"Office","address":"y","mode":"walk"}]"#
        try withStore(json) { store in
            let list = try store.load()
            #expect(list.places.map(\.id) == ["p1", "p2"])
            #expect(list.places[0].mode == .other("hover")) // kept as it came, never shown as another
            try store.save(list)
            #expect(try String(contentsOf: store.backupURL, encoding: .utf8) == json)
        }
    }

    @Test func anUnreadableFileIsBackedUpBeforeAnythingReplacesIt() throws {
        try withStore("not json") { store in
            #expect(try store.load() == PlaceList())
            try store.save(PlaceList([place("a", "Gym")]))
            #expect(try String(contentsOf: store.backupURL, encoding: .utf8) == "not json")
        }
    }

    @Test("A file that can't be opened is an error, not an empty list")
    func cantOpen() throws {
        try withStore { store in
            try FileManager.default.createDirectory(at: store.fileURL, withIntermediateDirectories: true)
            #expect(throws: (any Error).self) { try store.load() }
        }
    }
}
