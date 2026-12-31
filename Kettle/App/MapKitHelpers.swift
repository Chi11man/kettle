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
