import MapKit
import Observation
import SwiftUI

/// Apple Maps' suggestions while an address is typed (`MKLocalSearchCompleter`).
@MainActor @Observable
final class AddressCompleter: NSObject, MKLocalSearchCompleterDelegate {
    struct Suggestion: Identifiable, Hashable, Sendable {
        let id: Int
        let title: String
        let subtitle: String
    }

    private(set) var suggestions: [Suggestion] = []
    private(set) var problem: String?
    /// An answer has come for what's typed: an empty list then means nothing was found.
    private(set) var answered = false

    @ObservationIgnored private let completer = MKLocalSearchCompleter()

    override init() {
        super.init()
        completer.delegate = self
        completer.resultTypes = [.address, .pointOfInterest]
    }

    /// Suggestions near this point come first. A saved place is used, so searching never needs the phone's location.
    func prefer(near point: Coordinate) {
        completer.region = MKCoordinateRegion(center: point.clCoordinate, latitudinalMeters: 50_000, longitudinalMeters: 50_000)
    }

    func type(_ text: String) {
        problem = nil
        answered = false
        let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if text.isEmpty {
            completer.cancel()
            suggestions = []
        }
        completer.queryFragment = text
    }

    /// The suggestion's point on the map. nil: not found, or offline.
    func find(_ suggestion: Suggestion) async -> PlaceResult? {
        guard completer.results.indices.contains(suggestion.id) else { return nil }
        let completion = completer.results[suggestion.id]
        guard completion.title == suggestion.title, completion.subtitle == suggestion.subtitle else { return nil }
        let search = MKLocalSearch(request: MKLocalSearch.Request(completion: completion))
        return await withCheckedContinuation { waiter in
            search.start { response, _ in
                waiter.resume(returning: response?.mapItems.first.map { PlaceResult($0, title: suggestion.title) })
            }
        }
    }

    private func take() {
        suggestions = completer.results.enumerated().map { Suggestion(id: $0.offset, title: $0.element.title, subtitle: $0.element.subtitle) }
        answered = true
    }

    private func fail() {
        suggestions = []
        problem = "Can't search for addresses just now. Check your connection."
    }

    // Called on the main thread: the completer was made there.
    nonisolated func completerDidUpdateResults(_ completer: MKLocalSearchCompleter) {
        MainActor.assumeIsolated { self.take() }
    }

    nonisolated func completer(_ completer: MKLocalSearchCompleter, didFailWithError error: any Error) {
        MainActor.assumeIsolated { self.fail() }
    }
}

/// Search for an address, or (when saving a place) use where the phone is now.
struct AddressSearchView: View {
    let title: String
    var offersCurrentLocation = false
    /// Typed in already, from a pasted link.
    var startingWith = ""
    /// False: `onPick` shows what comes next.
    var closesWhenPicked = true
    let onPick: (PlaceResult) -> Void
    @Environment(Places.self) private var places
    @Environment(\.dismiss) private var dismiss
    @State private var completer = AddressCompleter()
    @State private var query = ""
    @State private var working = false
    @State private var problem: String?

    var body: some View {
        List {
            if offersCurrentLocation {
                Section {
                    Button { Task { await useCurrentLocation() } } label: {
                        Label("Use my current location", systemImage: "location.fill")
                    }
                } footer: {
                    Text("Looks up where you are once. The result is kept on this phone.")
                }
            }
            if working { ProgressView() }
            if let message = problem ?? completer.problem {
                Text(message).foregroundStyle(.secondary)
            } else if completer.answered, completer.suggestions.isEmpty, !query.isEmpty {
                Text("Nothing found. Try adding the town or postcode.").foregroundStyle(.secondary)
            }
            ForEach(completer.suggestions) { suggestion in
                Button { Task { await choose(suggestion) } } label: {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(suggestion.title).foregroundStyle(Color.primary)
                        if !suggestion.subtitle.isEmpty {
                            Text(suggestion.subtitle).font(.footnote).foregroundStyle(.secondary)
                        }
                    }
                }
            }
        }
        .disabled(working)
        .navigationTitle(title)
        .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: "Address or place")
        .autocorrectionDisabled()
        .onChange(of: query) {
            problem = nil
            completer.type(query)
        }
        .onAppear {
            if let near = places.list.places.lazy.compactMap(\.coordinate).first { completer.prefer(near: near) }
            if query.isEmpty { query = startingWith } // which searches for it
        }
    }

    private func choose(_ suggestion: AddressCompleter.Suggestion) async {
        await finish(orSay: "Couldn't find that on the map. Try another result, or check your connection.") {
            await completer.find(suggestion)
        }
    }

    private func useCurrentLocation() async {
        let feed = LocationFeed()
        guard await feed.requestPermission() else {
            problem = "\(Config.appName) can't use your location. Search for the address instead, or allow it in Settings → \(Config.appName) → Location."
            return
        }
        await finish(orSay: "Couldn't find where you are. Search for the address instead, or try again outdoors.") {
            guard let fix = await feed.singleFix(timeout: 15) else { return nil }
            let address = await PhoneGeocoder.address(at: fix.coordinate)
            return PlaceResult(name: "", address: address ?? "Where I was when I saved this", coordinate: fix.coordinate)
        }
    }

    private func finish(orSay failure: String, _ look: () async -> PlaceResult?) async {
        problem = nil
        working = true
        let result = await look()
        working = false
        guard let result else { return problem = failure }
        onPick(result)
        if closesWhenPicked { dismiss() }
    }
}
