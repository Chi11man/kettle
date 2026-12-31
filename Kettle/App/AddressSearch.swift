import MapKit
import Observation
import SwiftUI

/// Places on Apple Maps for the search screen, asked for by this phone. As someone types: Apple's suggestions
/// (`MKLocalSearchCompleter`), which complete half-typed words and find nothing for a whole name and address, so then its
/// full search (`MKLocalSearch`) too. For a pasted link: the full search only (LinkedSearch). Each new search ends the last,
/// whose answer is dropped if it still comes. Nothing searched for is logged or kept.
@MainActor @Observable
final class PlaceSearch: NSObject, MKLocalSearchCompleterDelegate {
    struct Suggestion: Identifiable, Hashable, Sendable {
        let id: Int
        let title: String
        let subtitle: String
    }

    enum Status { case idle, searching, done, failed }

    private(set) var status: Status = .idle
    private(set) var suggestions: [Suggestion] = []
    /// From the full search: complete places, ready to choose.
    private(set) var places: [PlaceResult] = []
    private(set) var note: String?

    private enum Wanted { case typed(String), link(LinkedText) }
    @ObservationIgnored private var wanted: Wanted?
    @ObservationIgnored private var near: Coordinate?
    @ObservationIgnored private var task: Task<Void, Never>?
    /// One for each search, so that an answer can only be to the latest.
    @ObservationIgnored private var completer: MKLocalSearchCompleter?
    @ObservationIgnored private var completions: [MKLocalSearchCompletion] = []

    /// Results near this point come first. A saved place is used, so searching never needs the phone's location.
    func prefer(near point: Coordinate) { near = point }

    private var region: MKCoordinateRegion? {
        near.map { MKCoordinateRegion(center: $0.clCoordinate, latitudinalMeters: 50_000, longitudinalMeters: 50_000) }
    }

    /// Searches for exactly this.
    func type(_ typed: String) {
        let text = typed.trimmingCharacters(in: .whitespacesAndNewlines)
        begin(.typed(text))
        guard !text.isEmpty else {
            suggestions = []
            status = .idle
            return
        }
        task = Task {
            try? await Task.sleep(for: .milliseconds(200)) // until they pause
            guard !Task.isCancelled else { return }
            let completer = MKLocalSearchCompleter()
            completer.resultTypes = [.address, .pointOfInterest]
            if let region { completer.region = region }
            completer.delegate = self
            self.completer = completer
            completer.queryFragment = text
        }
    }

    func look(for link: LinkedText) {
        begin(.link(link))
        suggestions = []
        task = Task {
            guard let outcome = await LinkedSearch.run(link, search: { await self.ask($0) }), !Task.isCancelled else { return }
            show(outcome.places, note: outcome.note, failed: outcome.failed)
        }
    }

    func tryAgain() {
        switch wanted {
        case .typed(let text): type(text)
        case .link(let link): look(for: link)
        case nil: break
        }
    }

    /// The suggestion's point on the map. nil: not found, or offline.
    func find(_ suggestion: Suggestion) async -> PlaceResult? {
        guard completions.indices.contains(suggestion.id) else { return nil }
        let completion = completions[suggestion.id]
        guard completion.title == suggestion.title, completion.subtitle == suggestion.subtitle else { return nil }
        guard case .found(let places) = await run(MKLocalSearch.Request(completion: completion), title: suggestion.title) else { return nil }
        return places.first
    }

    private func begin(_ next: Wanted) {
        task?.cancel()
        completer?.delegate = nil
        completer?.cancel()
        completer = nil
        wanted = next
        places = []
        note = nil
        status = .searching
    }

    private func show(_ found: [PlaceResult], note: String? = nil, failed: Bool) {
        places = found
        self.note = note
        status = failed ? .failed : .done
    }

    private func ask(_ text: String) async -> SearchAnswer {
        let request = MKLocalSearch.Request()
        request.naturalLanguageQuery = text
        request.resultTypes = [.address, .pointOfInterest]
        if let region { request.region = region }
        return await run(request, title: "")
    }

    private func run(_ request: MKLocalSearch.Request, title: String) async -> SearchAnswer {
        let search = MKLocalSearch(request: request)
        return await withCheckedContinuation { waiter in
            search.start { response, error in
                if let response {
                    waiter.resume(returning: .found(response.mapItems.map { PlaceResult($0, title: title) }))
                } else {
                    waiter.resume(returning: Self.isNotFound(error) ? .found([]) : .failed)
                }
            }
        }
    }

    /// Apple gives finding nothing as an error too.
    private nonisolated static func isNotFound(_ error: (any Error)?) -> Bool { (error as? MKError)?.code == .placemarkNotFound }

    // MARK: Suggestions

    private func suggested(by asked: ObjectIdentifier) {
        guard let completer, ObjectIdentifier(completer) == asked else { return }
        completions = completer.results
        suggestions = completions.enumerated().map { Suggestion(id: $0.offset, title: $0.element.title, subtitle: $0.element.subtitle) }
        guard suggestions.isEmpty, case .typed(let text) = wanted else {
            task?.cancel() // suggestions have come after all: no need for the full search
            places = []
            status = .done
            return
        }
        task?.cancel()
        status = .searching
        task = Task {
            let answer = await ask(text)
            guard !Task.isCancelled else { return }
            if case .found(let places) = answer { show(places, failed: false) } else { show([], failed: true) }
        }
    }

    private func suggestionsFailed(for asked: ObjectIdentifier, notFound: Bool) {
        guard let completer, ObjectIdentifier(completer) == asked else { return }
        if notFound { return suggested(by: asked) }
        task?.cancel()
        suggestions = []
        show([], failed: true)
    }

    // Called on the main thread: the completer was made there.
    nonisolated func completerDidUpdateResults(_ completer: MKLocalSearchCompleter) {
        let asked = ObjectIdentifier(completer)
        MainActor.assumeIsolated { self.suggested(by: asked) }
    }

    nonisolated func completer(_ completer: MKLocalSearchCompleter, didFailWithError error: any Error) {
        let asked = ObjectIdentifier(completer), notFound = Self.isNotFound(error)
        MainActor.assumeIsolated { self.suggestionsFailed(for: asked, notFound: notFound) }
    }
}

/// Search for an address, or (when saving a place) use where the phone is now.
struct AddressSearchView: View {
    let title: String
    var offersCurrentLocation = false
    /// A pasted link's place: its text is typed in already.
    var link: LinkedText?
    /// False: `onPick` shows what comes next.
    var closesWhenPicked = true
    let onPick: (PlaceResult) -> Void
    @Environment(Places.self) private var places
    @Environment(\.dismiss) private var dismiss
    @State private var search = PlaceSearch()
    @State private var query = ""
    /// The text is theirs now, not the link's.
    @State private var edited = false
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
            if working || (search.status == .searching && search.suggestions.isEmpty) { ProgressView() }
            if let problem {
                Text(problem).foregroundStyle(.secondary)
            } else if search.status == .failed {
                Text(SearchMessage.failed).foregroundStyle(.secondary)
                Button("Try again") { search.tryAgain() }
            } else if search.status == .done, search.suggestions.isEmpty, search.places.isEmpty {
                Text(SearchMessage.nothingFound(for: query)).foregroundStyle(.secondary)
            }
            if let note = search.note { Text(note).foregroundStyle(.secondary) }
            ForEach(search.suggestions) { suggestion in
                row(suggestion.title, suggestion.subtitle) { Task { await choose(suggestion) } }
            }
            ForEach(search.places, id: \.self) { place in
                row(place.title, place.address == place.title ? "" : place.address) { pick(place) }
            }
        }
        .disabled(working)
        .navigationTitle(title)
        .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: "Address or place")
        .autocorrectionDisabled()
        .onChange(of: query) {
            if !edited, query == link?.text { return } // being filled in, not typed
            edited = true
            problem = nil
            search.type(query)
        }
        .onAppear {
            if let near = places.list.places.lazy.compactMap(\.coordinate).first { search.prefer(near: near) }
            if let link, !edited, query.isEmpty {
                query = link.text
                search.look(for: link)
            }
        }
    }

    private func row(_ title: String, _ subtitle: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title).foregroundStyle(Color.primary)
                if !subtitle.isEmpty { Text(subtitle).font(.footnote).foregroundStyle(.secondary) }
            }
        }
    }

    private func pick(_ place: PlaceResult) {
        onPick(place)
        if closesWhenPicked { dismiss() }
    }

    private func choose(_ suggestion: PlaceSearch.Suggestion) async {
        await finish(orSay: "Couldn't find that on the map. Try another result, or check your connection.") {
            await search.find(suggestion)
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
        pick(result)
    }
}
