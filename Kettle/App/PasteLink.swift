import MapKit
import SwiftUI
import UniformTypeIdentifiers

/// "Paste link from Maps": a place copied from Google Maps or Apple Maps, instead of searching for its address. Apple's own
/// paste button, so the app sees the clipboard only when it's tapped. `onPick` comes only after the place has been shown
/// on a map and confirmed.
struct PasteLinkRow: View {
    let onPick: (PlaceResult) -> Void
    @State private var working = false
    @State private var problem: String?
    @State private var next: LinkStep?

    var body: some View {
        HStack {
            Label("Paste link from Maps", systemImage: "link")
            Spacer()
            if working {
                ProgressView()
            } else {
                PasteButton(supportedContentTypes: [.url, .plainText]) { items in
                    Task { await use(items) }
                }
                .labelStyle(.titleOnly)
                .buttonBorderShape(.capsule)
            }
        }
        .sheet(item: $next) { LinkedPlaceView(step: $0, onPick: onPick) }
        if let problem { Text(problem).font(.footnote).foregroundStyle(.orange) }
    }

    /// The link is used here and nowhere kept.
    private func use(_ items: [NSItemProvider]) async {
        problem = nil
        working = true
        defer { working = false }
        switch await MapLinkFollower().read(await Self.text(in: items)) {
        case .place(let place): next = .confirm(await LinkedPlaceFinder.result(for: place))
        case .search(let text): next = .search(text)
        case .applePlace(let id): next = await LinkedPlaceFinder.applePlace(id: id).map(LinkStep.confirm)
        case .short, .unreadable: break
        }
        if next == nil { problem = "Couldn't read that link. Search for the address instead." }
    }

    /// Everything copied, as text: some apps copy a link, some the link with the place's name.
    private static func text(in items: [NSItemProvider]) async -> String {
        var found: [String] = []
        for item in items {
            if item.canLoadObject(ofClass: URL.self) {
                found.append(await withCheckedContinuation { waiter in
                    _ = item.loadObject(ofClass: URL.self) { url, _ in waiter.resume(returning: url?.absoluteString ?? "") }
                })
            }
            if item.canLoadObject(ofClass: String.self) {
                found.append(await withCheckedContinuation { waiter in
                    _ = item.loadObject(ofClass: String.self) { text, _ in waiter.resume(returning: text ?? "") }
                })
            }
        }
        return found.joined(separator: "\n")
    }
}

/// What a pasted link leads to: a place to confirm or, with no point that can be relied on, a search to choose from.
enum LinkStep: Identifiable, Hashable {
    case confirm(PlaceResult)
    case search(String)
    var id: Self { self }
}

private struct LinkedPlaceView: View {
    @State var step: LinkStep
    let onPick: (PlaceResult) -> Void
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Group {
                switch step {
                case .search(let text):
                    AddressSearchView(title: "Which place?", startingWith: text, closesWhenPicked: false) { step = .confirm($0) }
                case .confirm(let place):
                    confirm(place)
                }
            }
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
            }
        }
    }

    private func confirm(_ place: PlaceResult) -> some View {
        Form {
            Section {
                VStack(alignment: .leading, spacing: 2) {
                    Text(place.title).font(.headline)
                    if !place.address.isEmpty, place.address != place.title {
                        Text(place.address).font(.subheadline).foregroundStyle(.secondary)
                    }
                }
                PlaceMap(name: place.title, coordinate: place.coordinate)
                    .listRowInsets(EdgeInsets())
            } footer: {
                Text("Is the pin in the right spot? If not, cancel and search for the address.")
            }
            Section {
                Button {
                    onPick(place)
                    dismiss()
                } label: {
                    Text("Use this place").frame(maxWidth: .infinity).font(.headline)
                }
            }
        }
        .navigationTitle("Is this the place?")
    }
}

/// Fills in what a link leaves out, with Apple Maps on this phone.
private enum LinkedPlaceFinder {
    static func result(for place: MapLink.LinkedPlace) async -> PlaceResult {
        async let there = PhoneGeocoder.details(at: place.coordinate)
        async let businesses = place.name == nil ? [] : nearby(place.coordinate)
        let found = await there
        var parts = found?.parts ?? PlaceParts()
        parts.business = PlaceParts.business(named: place.name, among: await businesses)
        return PlaceResult(name: place.name ?? "", address: place.address ?? found?.address ?? "", coordinate: place.coordinate, parts: parts)
    }

    static func applePlace(id: String) async -> PlaceResult? {
        guard let identifier = MKMapItem.Identifier(rawValue: id) else { return nil }
        let request = MKMapItemRequest(mapItemIdentifier: identifier)
        return await withCheckedContinuation { waiter in
            request.getMapItem { item, _ in waiter.resume(returning: item.map { PlaceResult($0, title: "") }) }
        }
    }

    /// The names of the businesses, stations and so on within a street's width or so.
    private static func nearby(_ point: Coordinate) async -> [String] {
        let search = MKLocalSearch(request: MKLocalPointsOfInterestRequest(center: point.clCoordinate, radius: 100))
        return await withCheckedContinuation { waiter in
            search.start { response, _ in waiter.resume(returning: response?.mapItems.compactMap(\.name) ?? []) }
        }
    }
}
