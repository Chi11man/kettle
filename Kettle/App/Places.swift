import Foundation
import Observation

/// This person's saved places, for every screen that shows them. They live in a file on this phone and nowhere
/// else: the Worker gets a place's name when a trip starts, as for any destination.
@MainActor @Observable
final class Places {
    private(set) var list = PlaceList()
    /// Why the places couldn't be read or saved. While they can't be read, nothing is saved over them.
    private(set) var problem: String?

    /// False while the file can't be read, when an empty `list` means nothing.
    private(set) var loaded = false

    @ObservationIgnored private let store: PlaceStore

    init(store: PlaceStore = .onThisPhone) {
        self.store = store
        load()
    }

    /// Reads the file if that hasn't worked yet (the phone may not have been unlocked since it restarted).
    func load() {
        guard !loaded else { return }
        do {
            list = try store.load()
            loaded = true
            problem = nil
        } catch {
            problem = "Your saved places can't be opened right now. Try again in a moment."
        }
    }

    func save(_ place: SavedPlace) { change { $0.save(place) } }
    func replace(with list: PlaceList) { change { $0 = list } }
    func restore(_ removed: PlaceList.Removed) { change { $0.restore(removed) } }
    func moveOthers(from offsets: IndexSet, to target: Int) { change { $0.moveOthers(from: offsets, to: target) } }

    func delete(id: SavedPlace.ID) -> PlaceList.Removed? {
        var removed: PlaceList.Removed?
        change { removed = $0.delete(id: id) }
        return removed
    }

    private func change(_ edit: (inout PlaceList) -> Void) {
        load()
        guard loaded else { return }
        var next = list
        edit(&next)
        guard next != list else { return }
        do {
            try store.save(next)
            list = next
            problem = nil
        } catch {
            problem = "That change couldn't be saved on this phone. Check it has free space, then try again."
        }
    }
}
