import CoreLocation
import MapKit

// MapKit on the phone: journey times and place search. Only Sendable values (numbers, names, Coordinate) leave
// these functions, so callers on the main actor never hold MapKit objects across an await.

extension Coordinate {
    init(_ c: CLLocationCoordinate2D) { self.init(latitude: c.latitude, longitude: c.longitude) }
    var clCoordinate: CLLocationCoordinate2D { CLLocationCoordinate2D(latitude: latitude, longitude: longitude) }
}

extension TravelMode {
    var mapKitType: MKDirectionsTransportType {
        switch self {
        case .drive: .automobile
        case .walk: .walking
        case .transit, .train: .transit
        }
    }
}

enum JourneyTime {
    /// Travel time in seconds from `origin` to `destination` by MapKit, leaving now. nil: MapKit has no answer
    /// (no route, no transit data there, or offline).
    static func seconds(from origin: Coordinate, to destination: Coordinate, mode: TravelMode) async -> Double? {
        let request = MKDirections.Request()
        request.source = MKMapItem(placemark: MKPlacemark(coordinate: origin.clCoordinate))
        request.destination = MKMapItem(placemark: MKPlacemark(coordinate: destination.clCoordinate))
        request.transportType = mode.mapKitType
        request.departureDate = Date()
        guard let response = try? await MKDirections(request: request).calculateETA() else { return nil }
        let seconds = response.expectedTravelTime
        return seconds.isFinite && seconds >= 0 ? seconds : nil
    }
}

/// A place found on the map, by search or as where the phone is.
struct PlaceResult: Hashable, Sendable {
    let name: String
    let address: String
    let coordinate: Coordinate
    /// For suggesting what the others are told. nil: nothing's known but the point.
    var parts: PlaceParts?

    /// Whether `name` is a name ("Waitrose") rather than the address's first line, or nothing.
    var isNamed: Bool { !name.isEmpty && !address.hasPrefix(name) }

    /// What to call it on this phone.
    var title: String { !name.isEmpty ? name : !address.isEmpty ? address : "Pinned place" }

    /// A new saved place there, for the person to name and check before it's saved.
    func toSave(mode: TravelMode) -> SavedPlace {
        SavedPlace(id: UUID().uuidString, name: isNamed ? DisplayName.shortened(name) ?? "" : "", address: address.isEmpty ? title : address,
                   mode: mode, latitude: coordinate.latitude, longitude: coordinate.longitude)
    }
}

extension PlaceResult {
    /// `title`: what the person tapped, for when Apple Maps gives no name.
    init(_ item: MKMapItem, title: String) {
        let mark = item.placemark
        self.init(name: item.name ?? title, address: mark.title ?? title, coordinate: Coordinate(mark.coordinate),
                  parts: PlaceParts(business: item.pointOfInterestCategory == nil ? nil : item.name,
                                    street: mark.thoroughfare, houseNumber: mark.subThoroughfare,
                                    area: mark.subLocality ?? mark.locality, postcode: mark.postalCode))
    }
}
